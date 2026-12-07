/**
 * Request routing by lease (WS3; spike docs/web-app/spikes/ws03-fly-replay.md).
 *
 * `ensureOwnership(userId, request)` is the lease step of `withUser` (WS1):
 *  - this process owns the user (lease renewed within 20 s, data loaded) ⇒
 *    "owner", with the epoch and the user's data;
 *  - another machine holds a live lease ⇒ a replay response
 *    `fly-replay: instance=<id>;timeout=5s;fallback=force_self` (owner from a
 *    ≤ 5 s cache, else one indexed query);
 *  - the lease is free, expired, or ours from an earlier boot ⇒ claim it
 *    (epoch + 1), load the user's data (`Server-Timing: user-load;dur=<ms>`),
 *    start the per-user recovery, ⇒ "owner".
 * A request that was already replayed (`fly-replay-src`) or bounced back
 * (`fly-replay-failed`) is never replayed again: the lease is re-read
 * uncached, claimed if expired, else 503 with `Retry-After: 2`.
 *
 * Owner responses carry `x-orbitutor-instance: <machine id>`
 * (`withOwnerHeaders`). `routeToOwner` is the cheap variant for proxy.ts.
 */
import { LeaseTable, leasePool, processIdentity, setLeaseLostHandler, type Clock, type LeaseIdentity, type Queryable } from "./lease.ts";
import { recoverUserAfterLoad } from "./recovery.ts";
import {
	defaultJobsRunning,
	defaultTurnsRunning,
	DRAIN_RETRY_AFTER_S,
	forgetActivity,
	IDLE_SWEEP_INTERVAL_MS,
	evictIdleUsers,
	isDraining,
	makeRoom,
	touchUser,
	type MachineControl,
} from "./shutdown.ts";
import { runAsUser, type UserContext } from "./user-context.ts";
import { ensureUserData, getLoadedUserData, unregisterUserData, type UserData } from "./user-data.ts";

export const FLY_REPLAY = "fly-replay";
export const FLY_REPLAY_SRC = "fly-replay-src";
export const FLY_REPLAY_FAILED = "fly-replay-failed";
export const INSTANCE_HEADER = "x-orbitutor-instance";
export const USER_LOAD_TIMING = "user-load";
export const RETRY_AFTER_S = 2;

export type OwnershipResult =
	| { kind: "owner"; userId: string; epoch: number; data: UserData; headers: Headers }
	| { kind: "response"; response: Response };

export interface OwnershipDeps {
	db: () => Queryable;
	identity: () => LeaseIdentity;
	clock: Clock;
	loadUser: (userId: string) => Promise<UserData>;
	/** The user's data when loaded on this machine, else undefined. */
	loadedUser: (userId: string) => UserData | undefined;
	unloadUser: (userId: string) => void;
	recover: (ctx: UserContext) => Promise<void>;
	turnsRunning: (userId: string, epoch: number) => Promise<boolean>;
	jobsRunning: (userId: string, epoch: number) => Promise<boolean>;
	/** Start the 10 s renewal and the idle sweep (off in tests). */
	timers: boolean;
}

function loadedUser(userId: string): UserData | undefined {
	try { return getLoadedUserData(userId); } catch { return undefined; }
}

const defaultDeps = (): OwnershipDeps => ({
	db: leasePool,
	identity: processIdentity,
	clock: () => performance.now(),
	loadUser: ensureUserData,
	loadedUser,
	unloadUser: (userId) => void unregisterUserData(userId),
	recover: recoverUserAfterLoad,
	turnsRunning: defaultTurnsRunning,
	jobsRunning: defaultJobsRunning,
	timers: true,
});

type LostListener = (userId: string) => void;

interface Machine {
	deps: OwnershipDeps;
	table: LeaseTable;
	locks: Map<string, Promise<unknown>>;
	lost: Set<LostListener>;
	idleTimer?: ReturnType<typeof setInterval>;
}

interface OwnershipGlobal { __lhHostedOwnership?: Machine }
const ownershipGlobal = globalThis as typeof globalThis & OwnershipGlobal;

function createMachine(deps: OwnershipDeps, lost = new Set<LostListener>()): Machine {
	const machine: Machine = {
		deps,
		locks: new Map(),
		lost,
		table: new LeaseTable({ db: deps.db, identity: deps.identity, clock: deps.clock, onLost: (userId, epoch) => void handleLeaseLost(userId, epoch) }),
	};
	return machine;
}

function machine(): Machine {
	return ownershipGlobal.__lhHostedOwnership ??= createMachine(defaultDeps());
}

setLeaseLostHandler((userId, epoch) => void handleLeaseLost(userId, epoch));

/** Test-only: a fresh machine with `deps` over the defaults. */
export function configureOwnershipForTests(deps: Partial<OwnershipDeps>): void {
	const previous = ownershipGlobal.__lhHostedOwnership;
	previous?.table.stopRenewing();
	if (previous?.idleTimer) clearInterval(previous.idleTimer);
	ownershipGlobal.__lhHostedOwnership = createMachine({ ...defaultDeps(), timers: false, ...deps });
}

/** The lease table (tests, and the drain). */
export function leaseTable(): LeaseTable {
	return machine().table;
}

/** The epoch this process holds for the user, if any. WS2's loader reads it
 * when it builds the user's write queue (the claim happens before the load). */
export function heldEpoch(userId: string): number | undefined {
	return machine().table.held.get(userId)?.epoch;
}

/** Run `listener(userId)` when this process loses a user's lease (stale
 * fence, refused renewal, self-fence): abort the user's runs (WS5). */
export function onLeaseLost(listener: LostListener): () => void {
	const m = machine();
	m.lost.add(listener);
	return () => m.lost.delete(listener);
}

// ─── per-user serialization ─────────────────────────────────────────────────

function withLock<T>(m: Machine, userId: string, fn: () => Promise<T>): Promise<T> {
	const previous = m.locks.get(userId) ?? Promise.resolve();
	const run = previous.then(fn);
	const tail = run.then(() => undefined, () => undefined);
	m.locks.set(userId, tail);
	void tail.then(() => {
		if (m.locks.get(userId) === tail) m.locks.delete(userId);
	});
	return run;
}

async function idle(m: Machine, userId: string): Promise<void> {
	for (let lock = m.locks.get(userId); lock; lock = m.locks.get(userId)) await lock;
}

// ─── responses ──────────────────────────────────────────────────────────────

/** The replay response. If no proxy honours it, the client sees a retryable 503. */
export function replayResponse(machineId: string): Response {
	return new Response(null, {
		status: 503,
		headers: { [FLY_REPLAY]: `instance=${machineId};timeout=5s;fallback=force_self`, "Retry-After": String(RETRY_AFTER_S), "Cache-Control": "no-store" },
	});
}

function replayTo(machineId: string): OwnershipResult {
	return { kind: "response", response: replayResponse(machineId) };
}

function retryLater(reason: string): OwnershipResult {
	return {
		kind: "response",
		response: Response.json({ error: reason }, { status: 503, headers: { "Retry-After": String(RETRY_AFTER_S), "Cache-Control": "no-store" } }),
	};
}

function ownerResult(m: Machine, userId: string, epoch: number, data: UserData, loadMs?: number): OwnershipResult {
	const headers = new Headers({ [INSTANCE_HEADER]: m.deps.identity().machineId });
	if (loadMs !== undefined) headers.set("Server-Timing", `${USER_LOAD_TIMING};dur=${loadMs.toFixed(1)}`);
	return { kind: "owner", userId, epoch, data, headers };
}

/** Copy the owner headers (instance, Server-Timing) onto the route's response. */
export function withOwnerHeaders(response: Response, result: OwnershipResult): Response {
	if (result.kind !== "owner") return response;
	const apply = (headers: Headers) => {
		for (const [name, value] of result.headers) {
			if (name.toLowerCase() === "server-timing") headers.append(name, value);
			else headers.set(name, value);
		}
	};
	try {
		apply(response.headers);
		return response;
	} catch {
		// Immutable headers (Response.redirect, fetched responses): copy.
		const copy = new Response(response.body, response);
		apply(copy.headers);
		return copy;
	}
}

// ─── ownership ──────────────────────────────────────────────────────────────

function isReplayed(request: Request): boolean {
	return request.headers.has(FLY_REPLAY_SRC) || request.headers.has(FLY_REPLAY_FAILED);
}

function ownedNow(m: Machine, userId: string): OwnershipResult | undefined {
	const lease = m.table.fresh(userId);
	if (!lease) return undefined;
	const data = m.deps.loadedUser(userId);
	return data ? ownerResult(m, userId, lease.epoch, data) : undefined;
}

/** The lease step of withUser. See the file comment. */
export async function ensureOwnership(userId: string, request: Request, options: { sessionId?: string } = {}): Promise<OwnershipResult> {
	const m = machine();
	touchUser(userId, m.deps.clock());
	const replayed = isReplayed(request);
	if (replayed) m.table.invalidate(userId);
	await idle(m, userId);

	const owned = ownedNow(m, userId);
	if (owned) return owned;

	if (!replayed) {
		const cached = m.table.cachedOwner(userId);
		if (cached) return replayTo(cached.machineId);
	}
	const row = await m.table.lookup(userId);
	const me = m.deps.identity();
	const claimable = !row || !row.live || row.machineId === me.machineId;
	if (!claimable) return replayed ? retryLater("The user's server is busy. Try again in a moment.") : replayTo(row.machineId);
	if (isDraining()) return retryLater("This server is restarting. Try again in a moment.");
	return withLock(m, userId, () => claimAndLoad(m, userId, replayed, options.sessionId ?? ""));
}

async function claimAndLoad(m: Machine, userId: string, replayed: boolean, sessionId: string): Promise<OwnershipResult> {
	const owned = ownedNow(m, userId);
	if (owned) return owned; // another request claimed while this one waited
	if (isDraining()) return retryLater("This server is restarting. Try again in a moment.");

	// Data left from an earlier lease of this process (self-fence, lost
	// lease): flush what still can be, then drop it before the new epoch.
	await dropUser(m, userId, { flush: "best-effort", release: false });

	if (!(await makeRoom(machineControl(), userId))) return retryLater("This server is full. Try again in a moment.");

	const claim = await m.table.claim(userId);
	if (!claim.claimed) {
		if (claim.lease.live && !replayed) return replayTo(claim.lease.machineId);
		return retryLater("The user's server is busy. Try again in a moment.");
	}
	const epoch = claim.lease.epoch;
	startTimers(m);
	const startedAt = performance.now();
	let data: UserData;
	try {
		data = await m.deps.loadUser(userId);
	} catch (error) {
		await m.table.release([userId]).catch(() => m.table.forget(userId));
		throw error;
	}
	const loadMs = performance.now() - startedAt;
	const ctx: UserContext = { userId, sessionId, epoch };
	void Promise.resolve().then(() => runAsUser(ctx, () => m.deps.recover(ctx))).catch((error: unknown) => console.error("[ownership] recovery failed:", error));
	return ownerResult(m, userId, epoch, data, loadMs);
}

/** proxy.ts's check: a replay response when another machine owns the user,
 * else null (continue; the route's ensureOwnership claims if needed). At
 * most one indexed query; never claims or loads. */
export async function routeToOwner(userId: string, request: Request): Promise<Response | null> {
	const m = machine();
	if (isReplayed(request)) return null;
	if (m.table.fresh(userId)) return null;
	const cached = m.table.cachedOwner(userId);
	if (cached) return replayResponse(cached.machineId);
	const row = await m.table.lookup(userId);
	if (row && row.live && row.machineId !== m.deps.identity().machineId) return replayResponse(row.machineId);
	return null;
}

// ─── dropping users ─────────────────────────────────────────────────────────

/** What happens to a user's machine state when it is unloaded (eviction,
 * lease lost, shutdown). boot.ts installs lifecycle.ts's ordered steps; the
 * default only flushes. Injected so this module (imported by proxy.ts) never
 * loads the plugin runtime or the model layer. */
export interface UnloadHooks {
	/** Before the lease is released: stop the user's work, and when `durable`
	 * make everything durable. Throws when that fails. */
	quiesce(userId: string, data: UserData, durable: boolean): Promise<void>;
	/** After the release, before the user is unregistered: free the user's
	 * machine resources (secrets, scratch). */
	teardown(userId: string, data: UserData): Promise<void>;
}

const DEFAULT_UNLOAD_HOOKS: UnloadHooks = {
	async quiesce(_userId, data, durable) {
		if (durable) await data.flush();
	},
	async teardown() {},
};

interface UnloadHooksGlobal { __lhHostedUnloadHooks?: UnloadHooks }
const hooksGlobal = globalThis as typeof globalThis & UnloadHooksGlobal;

/** Install the unload steps (boot.ts), or restore the default (undefined). */
export function configureUnloadHooks(hooks: UnloadHooks | undefined): void {
	hooksGlobal.__lhHostedUnloadHooks = hooks;
}

function unloadHooks(): UnloadHooks {
	return hooksGlobal.__lhHostedUnloadHooks ?? DEFAULT_UNLOAD_HOOKS;
}

/** "required": a failed quiesce throws and the user stays loaded (eviction:
 * nothing unconfirmed is dropped). "best-effort": logged. "none": the lease
 * is gone, nothing more may be written. */
type FlushMode = "required" | "best-effort" | "none";

async function dropUser(m: Machine, userId: string, options: { flush: FlushMode; release: boolean }): Promise<void> {
	const data = m.deps.loadedUser(userId);
	const hooks = unloadHooks();
	if (data) {
		try { await hooks.quiesce(userId, data, options.flush !== "none"); }
		catch (error) {
			if (options.flush === "required") throw error;
			console.error("[ownership] flush before unloading a user failed:", error);
		}
	}
	if (options.release && m.table.held.has(userId)) {
		try { await m.table.release([userId]); }
		catch (error) {
			m.table.forget(userId);
			console.error("[ownership] releasing a lease failed (it expires within the TTL):", error);
		}
	} else {
		m.table.forget(userId);
	}
	if (data) {
		try { await hooks.teardown(userId, data); }
		catch (error) { console.error("[ownership] freeing a user's machine resources failed:", error); }
		m.deps.unloadUser(userId);
		try { await data.dispose(); }
		catch (error) { console.error("[ownership] disposing a user failed:", error); }
	}
}

/** This process lost the user's lease at `epoch` (stale fence, refused
 * renewal, self-fence): stop serving the user, drop the cache unflushed (its
 * writes are refused anyway), and tell the listeners. A newer claim of this
 * process is left alone. */
export function handleLeaseLost(userId: string, epoch: number): Promise<void> {
	const m = machine();
	return withLock(m, userId, async () => {
		const held = m.table.held.get(userId);
		if (held && held.epoch !== epoch) return;
		await dropUser(m, userId, { flush: "none", release: false });
		for (const listener of m.lost) {
			try { listener(userId); } catch (error) { console.error("[ownership] lease-lost listener failed:", error); }
		}
	});
}

// ─── machine control (drain, eviction, cap) ─────────────────────────────────

function startTimers(m: Machine): void {
	if (!m.deps.timers) return;
	m.table.startRenewing();
	if (!m.idleTimer) {
		m.idleTimer = setInterval(() => void evictIdleUsers(machineControl()).catch((error: unknown) => console.error("[ownership] idle eviction failed:", error)), IDLE_SWEEP_INTERVAL_MS);
		m.idleTimer.unref?.();
	}
}

/** The MachineControl the drain, the idle sweep and the cap work on. */
export function machineControl(): MachineControl {
	const m = machine();
	const epochOf = (userId: string) => m.table.held.get(userId)?.epoch ?? 0;
	return {
		clock: m.deps.clock,
		loadedUsers: () => [...m.table.held.keys()].filter((userId) => m.deps.loadedUser(userId) !== undefined),
		turnsRunning: (userId) => m.deps.turnsRunning(userId, epochOf(userId)),
		jobsRunning: (userId) => m.deps.jobsRunning(userId, epochOf(userId)),
		async flush(userId) {
			// The drain's durable step: the full quiesce (lifecycle.ts), before the release.
			const data = m.deps.loadedUser(userId);
			if (data) await unloadHooks().quiesce(userId, data, true);
		},
		async release(userIds) {
			await m.table.release(userIds);
		},
		stopRenewing() {
			m.table.stopRenewing();
			if (m.idleTimer) clearInterval(m.idleTimer);
			m.idleTimer = undefined;
		},
		async dispose(userId) {
			await dropUser(m, userId, { flush: "none", release: false });
			forgetActivity(userId);
		},
		evict(userId) {
			// Called from makeRoom inside the incoming user's lock, so only the
			// evicted user's lock is taken here. A failed flush keeps the user
			// loaded (throws): nothing unconfirmed is dropped.
			return withLock(m, userId, () => dropUser(m, userId, { flush: "required", release: true }));
		},
		sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	};
}
