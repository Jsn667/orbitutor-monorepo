/**
 * Drain, idle eviction and the loaded-user cap of one hosted machine (WS3;
 * spike docs/web-app/spikes/ws03-fly-replay.md).
 *
 * SIGTERM sequence (spike, in this order):
 *   1. refuse new turns (`isDraining()` / `drainRefusal()`), claim no new user;
 *   2. wait for running turns, up to kill_timeout minus a margin;
 *   3. flush every loaded user;
 *   4. release their leases (expires_at = now()) so another machine claims
 *      them at once, and stop renewing;
 *   5. close SSE clients so they reconnect (to the new owner);
 *   6. dispose the users, then exit.
 *
 * Idle eviction: a user with no request for 15 min, no running turn or job
 * and no open SSE stream is flushed, released and unloaded. The cap: before
 * claiming a new user at `ORBITUTOR_MAX_LOADED_USERS` loaded users, the
 * least recently active user without turns, jobs or SSE is evicted; with none,
 * the claim is refused (503).
 *
 * The orchestration works on a `MachineControl` (ownership.ts provides the
 * real one) so tests drive it with fakes and a fake clock.
 */
import type { Clock } from "./lease.ts";
import { isHosted } from "./mode.ts";
import { runAsUser } from "./user-context.ts";
import { getLoadedUserData } from "./user-data.ts";

export const IDLE_EVICTION_MS = 15 * 60_000;
export const IDLE_SWEEP_INTERVAL_MS = 60_000;
/** Default cap of loaded users per machine (open question: size it from the
 * measured memory per user). */
export const DEFAULT_MAX_LOADED_USERS = 100;
/** Default for `ORBITUTOR_KILL_TIMEOUT_S`: must match fly.toml `kill_timeout`. */
export const DEFAULT_KILL_TIMEOUT_S = 300;
/** Time kept back from kill_timeout for flush + release + SSE close. */
export const DRAIN_MARGIN_MS = 20_000;
export const DRAIN_RETRY_AFTER_S = 2;
/** The one message of every busy 503 (draining, full, owner busy), user decision. */
export const BUSY_MESSAGE = "OrbiTutor is busy. Retrying…";

interface ShutdownState {
	draining: boolean;
	drain?: Promise<DrainReport>;
	installed: boolean;
	lastActivity: Map<string, number>;
	sse: Map<string, Set<() => void>>;
}
interface ShutdownGlobal { __lhHostedShutdown?: ShutdownState }
const initialState = (): ShutdownState => ({ draining: false, installed: false, lastActivity: new Map(), sse: new Map() });
const state: ShutdownState = (globalThis as typeof globalThis & ShutdownGlobal).__lhHostedShutdown ??= initialState();

// ─── activity ───────────────────────────────────────────────────────────────

/** Record a request for the user (ownership.ts calls this on every request). */
export function touchUser(userId: string, at: number): void {
	state.lastActivity.set(userId, at);
}

export function lastActivity(userId: string): number | undefined {
	return state.lastActivity.get(userId);
}

export function forgetActivity(userId: string): void {
	state.lastActivity.delete(userId);
}

/** Register an open SSE stream of the user. `close` ends the stream (the
 * client reconnects, through the router, to the current owner). Returns the
 * unregister function, called when the stream ends. An open stream keeps the
 * user from idle eviction. */
export function registerSseClient(userId: string, close: () => void): () => void {
	let set = state.sse.get(userId);
	if (!set) state.sse.set(userId, (set = new Set()));
	set.add(close);
	return () => {
		const current = state.sse.get(userId);
		current?.delete(close);
		if (current?.size === 0) state.sse.delete(userId);
	};
}

export function hasSseClients(userId: string): boolean {
	return (state.sse.get(userId)?.size ?? 0) > 0;
}

/** Close the user's SSE streams (all users when omitted). */
export function closeSseClients(userId?: string): number {
	const own = userId === undefined ? undefined : state.sse.get(userId);
	const entries: Array<[string, Set<() => void>]> = userId === undefined ? [...state.sse] : own ? [[userId, own]] : [];
	let closed = 0;
	for (const [id, set] of entries) {
		state.sse.delete(id);
		for (const close of set) {
			closed++;
			try { close(); } catch (error) { console.error("[shutdown] closing an SSE stream failed:", error); }
		}
	}
	return closed;
}

// ─── draining ───────────────────────────────────────────────────────────────

export function isDraining(): boolean {
	return state.draining;
}

/** For routes that start turns: a 503 while the machine drains, else null. */
export function drainRefusal(): Response | null {
	if (!state.draining) return null;
	return Response.json({ error: BUSY_MESSAGE }, {
		status: 503,
		headers: { "Retry-After": String(DRAIN_RETRY_AFTER_S), "Cache-Control": "no-store" },
	});
}

/** GET /api/healthz: no auth, no database, no user data. 200 while serving,
 * 503 once the machine drains; 404 on desktop (not a desktop route). */
export function healthResponse(): Response {
	if (!isHosted()) return new Response(null, { status: 404 });
	return Response.json({ status: state.draining ? "draining" : "ok" }, { status: state.draining ? 503 : 200, headers: { "Cache-Control": "no-store" } });
}

/** What drain, eviction and the cap need from the machine (ownership.ts). */
export interface MachineControl {
	clock: Clock;
	/** Users whose lease this process holds and whose data is loaded. */
	loadedUsers(): string[];
	turnsRunning(userId: string): Promise<boolean>;
	jobsRunning(userId: string): Promise<boolean>;
	flush(userId: string): Promise<void>;
	/** Release the leases (expires_at = now()) and forget them locally. */
	release(userIds: string[]): Promise<void>;
	stopRenewing(): void;
	/** Unregister and dispose the user's data (no flush, no release). */
	dispose(userId: string): Promise<void>;
	/** Flush, release, dispose one user (eviction). */
	evict(userId: string, reason: "idle" | "cap"): Promise<void>;
	sleep(ms: number): Promise<void>;
}

export interface DrainOptions {
	/** Wait for running turns at most this long. */
	turnWaitMs: number;
	pollMs?: number;
}

export interface DrainReport {
	steps: string[];
	users: string[];
	turnsStillRunning: string[];
	flushFailed: string[];
}

/** kill_timeout minus the margin (`ORBITUTOR_KILL_TIMEOUT_S`, seconds). */
export function turnWaitMs(): number {
	const raw = Number(process.env.ORBITUTOR_KILL_TIMEOUT_S);
	const killTimeoutS = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_KILL_TIMEOUT_S;
	return Math.max(0, killTimeoutS * 1000 - DRAIN_MARGIN_MS);
}

/** The loaded-user cap (`ORBITUTOR_MAX_LOADED_USERS`). */
export function maxLoadedUsers(): number {
	const raw = Number(process.env.ORBITUTOR_MAX_LOADED_USERS);
	return Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_MAX_LOADED_USERS;
}

/** The SIGTERM sequence. Runs once; later calls share the first run. */
export function drainMachine(control: MachineControl, options: DrainOptions): Promise<DrainReport> {
	state.draining = true;
	state.drain ??= runDrain(control, options);
	return state.drain;
}

async function runDrain(control: MachineControl, options: DrainOptions): Promise<DrainReport> {
	const report: DrainReport = { steps: ["refuse-turns"], users: control.loadedUsers(), turnsStillRunning: [], flushFailed: [] };
	const deadline = control.clock() + options.turnWaitMs;
	const pollMs = options.pollMs ?? 500;
	report.steps.push("await-turns");
	for (;;) {
		const running: string[] = [];
		for (const userId of control.loadedUsers()) if (await control.turnsRunning(userId).catch(() => false)) running.push(userId);
		if (running.length === 0 || control.clock() >= deadline) {
			report.turnsStillRunning = running;
			break;
		}
		await control.sleep(Math.min(pollMs, Math.max(0, deadline - control.clock())));
	}
	const users = control.loadedUsers();
	report.users = users;
	report.steps.push("flush");
	await Promise.all(users.map(async (userId) => {
		try { await control.flush(userId); }
		catch (error) {
			report.flushFailed.push(userId);
			console.error(`[shutdown] flush failed for a user:`, error);
		}
	}));
	report.steps.push("release");
	try { await control.release(users); }
	catch (error) { console.error("[shutdown] releasing leases failed (they expire within the TTL):", error); }
	control.stopRenewing();
	report.steps.push("close-sse");
	closeSseClients();
	report.steps.push("dispose");
	await Promise.all(users.map((userId) => control.dispose(userId).catch((error: unknown) => console.error("[shutdown] dispose failed:", error))));
	return report;
}

// ─── idle eviction and the cap ──────────────────────────────────────────────

async function evictable(control: MachineControl, userId: string): Promise<boolean> {
	if (hasSseClients(userId)) return false;
	if (await control.turnsRunning(userId).catch(() => true)) return false;
	if (await control.jobsRunning(userId).catch(() => true)) return false;
	return true;
}

async function tryEvict(control: MachineControl, userId: string, reason: "idle" | "cap"): Promise<boolean> {
	try {
		await control.evict(userId, reason);
		forgetActivity(userId);
		return true;
	} catch (error) {
		console.error(`[shutdown] ${reason} eviction failed; the user stays loaded:`, error);
		return false;
	}
}

/** Evict users idle for 15 min (no request, turn, job or SSE). Returns them. */
export async function evictIdleUsers(control: MachineControl): Promise<string[]> {
	if (state.draining) return [];
	const now = control.clock();
	const evicted: string[] = [];
	for (const userId of control.loadedUsers()) {
		const last = state.lastActivity.get(userId) ?? -Infinity;
		if (now - last < IDLE_EVICTION_MS) continue;
		if (!(await evictable(control, userId))) continue;
		// Re-check: a request may have arrived while the probes ran.
		if (control.clock() - (state.lastActivity.get(userId) ?? -Infinity) < IDLE_EVICTION_MS) continue;
		if (!(await tryEvict(control, userId, "idle"))) continue;
		evicted.push(userId);
	}
	return evicted;
}

/** Make room for one more user under the cap. True when there is room
 * (possibly after evicting the least recently active idle user). */
export async function makeRoom(control: MachineControl, incomingUserId: string, cap = maxLoadedUsers()): Promise<boolean> {
	const loaded = control.loadedUsers().filter((id) => id !== incomingUserId);
	if (loaded.length < cap) return true;
	const byAge = [...loaded].sort((a, b) => (state.lastActivity.get(a) ?? -Infinity) - (state.lastActivity.get(b) ?? -Infinity));
	for (const userId of byAge) {
		if (!(await evictable(control, userId))) continue;
		if (await tryEvict(control, userId, "cap")) return true;
	}
	return false;
}

// ─── default work probes (turns, jobs) ──────────────────────────────────────

/** True when one of the user's chats has a teacher turn or a compaction in
 * flight on this machine. */
export async function defaultTurnsRunning(userId: string, epoch: number): Promise<boolean> {
	const [{ isTurnRunning }, { compactionInFlight }] = await Promise.all([import("@orbitutor/server/server/turn-liveness.ts"), import("@orbitutor/server/server/compaction.ts")]);
	const data = getLoadedUserData(userId);
	return runAsUser({ userId, sessionId: "", epoch }, () => data.stores.chatStore.listChats().some((chat) => isTurnRunning(chat.id) || compactionInFlight(chat.id)));
}

/** True when one of the user's jobs has a live loop on this machine. */
export async function defaultJobsRunning(userId: string, epoch: number): Promise<boolean> {
	const { isJobLive } = await import("@orbitutor/server/agent/subagents/aborts.ts");
	const data = getLoadedUserData(userId);
	return runAsUser({ userId, sessionId: "", epoch }, () => data.stores.chatStore.listChats().some((chat) => data.stores.jobStore.listJobs(chat.id).some((job) => isJobLive(job.id))));
}

// ─── SIGTERM ────────────────────────────────────────────────────────────────

/** Install the SIGTERM drain (hosted only; instrumentation.ts calls it).
 * Next's own SIGTERM handler exits at once unless NEXT_MANUAL_SIG_HANDLE=1. */
export function installShutdownHandler(): void {
	if (state.installed) return;
	state.installed = true;
	if (process.env.NEXT_MANUAL_SIG_HANDLE !== "1") {
		console.error("[shutdown] NEXT_MANUAL_SIG_HANDLE is not 1: Next exits on SIGTERM before the drain finishes");
	}
	// `on`, not `once`: a second SIGTERM (a process-group signal plus the one
	// `next dev` forwards to its server) must not hit the default handler,
	// which would kill the process mid-drain. Later signals are ignored.
	let received = false;
	process.on("SIGTERM", () => {
		if (received) return;
		received = true;
		void (async () => {
			try {
				const { machineControl } = await import("./ownership.ts");
				const control = machineControl();
				console.log(`[shutdown] SIGTERM: draining ${control.loadedUsers().length} loaded user(s)`);
				const report = await drainMachine(control, { turnWaitMs: turnWaitMs() });
				console.log(`[shutdown] drained: ${report.steps.join(" → ")}`);
				if (report.turnsStillRunning.length) console.error(`[shutdown] ${report.turnsStillRunning.length} user(s) still had a turn running at the deadline`);
				if (report.flushFailed.length) console.error(`[shutdown] flush failed for ${report.flushFailed.length} user(s)`);
			} catch (error) {
				console.error("[shutdown] drain failed:", error);
			}
			// A stop is not a failure: exit 0 so no restart policy revives the machine.
			process.exit(0);
		})();
	});
}

/** Test-only: reset drain/activity state. */
export function resetShutdownStateForTests(): void {
	state.draining = false;
	state.drain = undefined;
	state.lastActivity.clear();
	state.sse.clear();
}
