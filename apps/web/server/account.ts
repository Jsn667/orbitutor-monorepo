/**
 * Account lifecycle of hosted mode (WS11): export and delete.
 *
 * Export (`GET /api/account/export`): a ZIP streamed straight to the browser
 * (no copy at rest, no download link to leak; the session cookie is the only
 * credential). Contents:
 *   manifest.json            format, version, exportedAt, row and file counts
 *   account.json             profile (id, name, email, image, dates) and the
 *                            linked sign-in providers (no OAuth tokens)
 *   keys.json                the names of the stored API keys/secrets only,
 *                            never a value, ciphertext or data key
 *   data/<table>.json        every row of the user's app tables (EXPORT_TABLES),
 *                            in store order, without the user_id column
 *   files/<key>              every object under u/<userId>/ (chat images as
 *                            img/<sha256>, which chat records reference as
 *                            `lh-blob:img/<sha256>`; uploads; plugin files)
 * The tables are read in one repeatable-read transaction after the user's
 * write queue is flushed, so the export is a consistent snapshot.
 *
 * Delete (`POST /api/account/delete` with `{confirm: <the account email>}`):
 *   1. revoke every session (Better Auth), so no new request authenticates;
 *   2. stop the user's live work: close SSE streams, abort turns/jobs/
 *      extractions and dispose the plugin runtime, drop model state;
 *   3. close the user's write queue (flushes what is queued, refuses more);
 *   4. one transaction as the user: queue the purge of `u/<id>/` and
 *      `exports/<id>/` (pending_purges), append the audit entry, and
 *      `DELETE FROM "user"` (every app table cascades, the lease row too);
 *   5. drop the in-memory cache and the local lease, remove the scratch dir;
 *   6. run the purge job now; failures are retried by the sweeper.
 * The lease is kept until the user row is gone: a lease claim needs the user
 * row (foreign key), so nobody can claim and reload the user after step 4.
 *
 * Steps 2, 3 and 5 reuse WS14's lifecycle (src/server/hosted/lifecycle.ts:
 * `stopDeletedUserWork`, then ownership's dispose with its unload hooks).
 */
import { createHmac } from "node:crypto";
import * as fs from "node:fs/promises";
import pg from "pg";
import { blobStore, userPrefix, type BlobStore } from "./blobs.ts";
import { optionalEnv, requireEnv } from "./env.ts";
import { machineControl } from "./ownership.ts";
import { SESSION_COOKIE_NAME } from "./request-guards.ts";
import { requireUser } from "./user-context.ts";
import { stopDeletedUserWork } from "./lifecycle.ts";
import { getLoadedUserData, markUserDataDeleted, type UserData } from "./user-data.ts";
import { zipStream, type ZipEntry } from "./zip.ts";
import { cleanStoredErrors } from "@orbitutor/core/saved-errors";

const NO_STORE = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { ...NO_STORE, ...headers } });

// ── Database ────────────────────────────────────────────────────────────────

const poolGlobal = globalThis as typeof globalThis & { __lhHostedAccountPool?: pg.Pool };

/** Use this pool (the app role) for account queries and the purge job (tests). */
export function configureAccountPool(pool: pg.Pool | undefined): void {
	poolGlobal.__lhHostedAccountPool = pool;
}

function pool(): pg.Pool {
	return poolGlobal.__lhHostedAccountPool ??= new pg.Pool({ connectionString: requireEnv("DATABASE_URL"), max: 4 });
}

/** One transaction as the app role with `app.user_id` set, so RLS applies. */
async function asUser<T>(userId: string, fn: (client: pg.PoolClient) => Promise<T>, begin = "BEGIN"): Promise<T> {
	const client = await pool().connect();
	let broken: Error | undefined;
	try {
		await client.query(begin);
		await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
		const result = await fn(client);
		await client.query("COMMIT");
		return result;
	} catch (error) {
		await client.query("ROLLBACK").catch((rollbackError: unknown) => {
			broken = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
		});
		throw error;
	} finally {
		client.release(broken);
	}
}

// ── Export ──────────────────────────────────────────────────────────────────

/** The user's app tables in the export, with the order rows are listed in. */
export const EXPORT_TABLES = [
	{ table: "settings", orderBy: "user_id" },
	{ table: "chats", orderBy: "created_at, id" },
	{ table: "chat_images", orderBy: "chat_id, snapshot_id" },
	{ table: "jobs", orderBy: "created_at, id" },
	{ table: "graph_nodes", orderBy: "seq" },
	{ table: "graph_chains", orderBy: "seq" },
	{ table: "graph_checkpoints", orderBy: "seq" },
	{ table: "graph_coverage", orderBy: "seq" },
	{ table: "graph_sources", orderBy: "seq" },
	{ table: "graph_positions", orderBy: "seq" },
	{ table: "graph_meta", orderBy: "key" },
	{ table: "themes", orderBy: "id" },
	{ table: "prompt_overrides", orderBy: "path" },
	{ table: "plugin_agent_records", orderBy: "plugin_id, id" },
	{ table: "plugin_task_records", orderBy: "plugin_id, id" },
	{ table: "uploads", orderBy: "created_at, id" },
	{ table: "practice_reviews", orderBy: "seq" },
] as const;

/** Tables with a user column that are deliberately NOT exported as rows:
 * secrets (only their names go to keys.json), machine state, and the
 * account tables summarized in account.json. A test fails when a new user
 * table is in neither list. */
export const EXPORT_EXCLUDED_TABLES = {
	user_secrets: "secret values: only the key names are exported (keys.json)",
	user_deks: "the wrapped data key",
	user_leases: "machine ownership state",
	pending_purges: "deletion bookkeeping",
	audit_log: "security log",
	session: "session tokens",
	account: "OAuth tokens: provider ids are summarized in account.json",
} as const;

export const EXPORT_FORMAT = { format: "orbitutor-account-export", version: 1 } as const;

interface ExportSnapshot {
	account: Record<string, unknown>;
	keys: { name: string; updatedAt: unknown }[];
	tables: { table: string; rows: Record<string, unknown>[] }[];
}

async function readExportSnapshot(userId: string): Promise<ExportSnapshot> {
	return asUser(userId, async (client) => {
		const user = await client.query(`SELECT id, name, email, "emailVerified", image, "createdAt", "updatedAt" FROM "user" WHERE id = $1`, [userId]);
		const providers = await client.query(`SELECT "providerId", "accountId", "createdAt" FROM "account" WHERE "userId" = $1 ORDER BY "createdAt", id`, [userId]);
		const secrets = await client.query<{ name: string; updated_at: unknown }>("SELECT name, updated_at FROM user_secrets WHERE user_id = $1 ORDER BY name", [userId]);
		const tables: ExportSnapshot["tables"] = [];
		for (const { table, orderBy } of EXPORT_TABLES) {
			const { rows } = await client.query(`SELECT * FROM ${table} WHERE user_id = $1 ORDER BY ${orderBy}`, [userId]);
			// An older version could save a provider's raw error, with a part of a key.
			for (const row of rows) for (const stored of [row.record, row.json]) if (typeof stored === "object" && stored !== null) cleanStoredErrors(stored);
			tables.push({ table, rows: rows.map(({ user_id: _owner, ...row }) => row) });
		}
		return {
			account: { ...user.rows[0], providers: providers.rows },
			keys: secrets.rows.map((row) => ({ name: row.name, updatedAt: row.updated_at })),
			tables,
		};
	}, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
}

const encodeJson = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);

/** Blobs that are already compressed (images, PDFs) are stored, not deflated. */
const STORED_PREFIXES = ["img/", "uploads/"];

/** The export archive's entries, for `zipStream`. Reads the database now;
 * blobs are fetched one at a time as the archive is pulled. */
export async function accountExportEntries(userId: string, options: { store?: BlobStore; now?: Date } = {}): Promise<AsyncIterable<ZipEntry>> {
	const store = options.store ?? blobStore();
	const exportedAt = (options.now ?? new Date()).toISOString();
	const snapshot = await readExportSnapshot(userId);
	const prefix = userPrefix(userId);
	const keys = (await store.list(prefix)).filter((key) => key.startsWith(prefix)).sort();
	const manifest = {
		...EXPORT_FORMAT,
		exportedAt,
		userId,
		tables: Object.fromEntries(snapshot.tables.map(({ table, rows }) => [table, rows.length])),
		files: keys.length,
	};
	return (async function* () {
		yield { name: "manifest.json", data: encodeJson(manifest) };
		yield { name: "account.json", data: encodeJson(snapshot.account) };
		yield { name: "keys.json", data: encodeJson(snapshot.keys) };
		for (const { table, rows } of snapshot.tables) yield { name: `data/${table}.json`, data: encodeJson(rows) };
		for (const key of keys) {
			const bytes = await store.get(key);
			if (!bytes) continue; // deleted since the listing
			const relative = key.slice(prefix.length);
			yield { name: `files/${relative}`, data: bytes, compress: !STORED_PREFIXES.some((p) => relative.startsWith(p)) };
		}
	})();
}

/** GET /api/account/export (inside withUser). */
export async function handleAccountExport(_request: Request): Promise<Response> {
	const { userId } = requireUser();
	const now = new Date();
	let entries: AsyncIterable<ZipEntry>;
	try {
		// Queued writes first, so the snapshot holds everything the user saw.
		await getLoadedUserData(userId).flush();
		entries = await accountExportEntries(userId, { now });
	} catch (error) {
		console.error("[account] export failed:", error);
		return json({ error: "Service unavailable." }, 503);
	}
	return new Response(zipStream(entries, now), {
		headers: {
			...NO_STORE,
			"Content-Type": "application/zip",
			"Content-Disposition": `attachment; filename="orbitutor-export-${now.toISOString().slice(0, 10)}.zip"`,
			"X-Content-Type-Options": "nosniff",
		},
	});
}

// ── Audit ───────────────────────────────────────────────────────────────────

/** Keyed hash of the client IP (`fly-client-ip`, decisions log), so the log
 * holds no address; null when unknown. The key derives from BETTER_AUTH_SECRET. */
export function hashClientIp(ip: string | null | undefined): string | null {
	const secret = optionalEnv("BETTER_AUTH_SECRET");
	if (!ip || !secret) return null;
	const key = createHmac("sha256", secret).update("orbitutor-audit-ip-v1").digest();
	return createHmac("sha256", key).update(ip.trim()).digest("hex");
}

export const AUDIT_ACCOUNT_DELETED = "account.deleted";

// ── Delete ──────────────────────────────────────────────────────────────────

const MAX_BODY_BYTES = 4096;

async function readConfirm(request: Request): Promise<string | null> {
	try {
		const text = await request.text();
		if (text.length > MAX_BODY_BYTES) return null;
		const body = JSON.parse(text) as unknown;
		if (!body || typeof body !== "object" || Array.isArray(body)) return null;
		const confirm = (body as Record<string, unknown>).confirm;
		return typeof confirm === "string" ? confirm : null;
	} catch {
		return null;
	}
}

/** The typed confirmation must equal the account email (trimmed, case-insensitive). */
export function confirmationMatches(confirm: string, email: string): boolean {
	return confirm.trim().toLowerCase() === email.trim().toLowerCase() && email.trim() !== "";
}

async function revokeAllSessions(userId: string): Promise<void> {
	const { getAuth } = await import("./auth.ts");
	const context = await getAuth().$context;
	await context.internalAdapter.deleteUserSessions(userId);
}

function logged(step: string): (error: unknown) => void {
	return (error) => console.error(`[account] ${step} failed during deletion:`, error);
}

/** Tear the user down on this machine and delete every row of theirs. See
 * the file comment for the order. Throws when the database deletion fails
 * (the user is then signed out and unloaded, with their data intact). */
export async function deleteAccount(userId: string, options: { ipHash?: string | null } = {}): Promise<void> {
	let data: UserData | undefined;
	try { data = getLoadedUserData(userId); } catch { data = undefined; }
	const scratchDir = data?.scratchDir;

	await revokeAllSessions(userId);

	// Steps 2, 3 and 5 are lifecycle.ts's unload (WS14): stop the work now,
	// keep the lease until the user row is gone, then ownership's dispose
	// (teardown: secrets, scratch; unregister; close the queue).
	await stopDeletedUserWork(userId);

	// Commit what is queued and refuse later writes (aborted runs settling).
	if (data) {
		markUserDataDeleted(data);
		await data.dispose().catch(logged("closing the write queue"));
	}

	try {
		await asUser(userId, async (client) => {
			await client.query("SELECT purge_enqueue_user($1)", [userId]);
			await client.query("SELECT audit_record($1, $2, $3)", [userId, AUDIT_ACCOUNT_DELETED, options.ipHash ?? null]);
			await client.query(`DELETE FROM "user" WHERE id = $1`, [userId]);
		});
	} finally {
		await machineControl().dispose(userId).catch(logged("dropping the cache"));
		if (scratchDir) await fs.rm(scratchDir, { recursive: true, force: true }).catch(logged("removing the scratch dir"));
	}

	startPurgeSweeper();
	void kickPendingPurges();
}

/** Expires the session cookie in the browser (the row is already gone). */
const CLEAR_SESSION_COOKIE = `${SESSION_COOKIE_NAME}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax`;

/** POST /api/account/delete (inside withUser: CSRF and session checked). */
export async function handleAccountDelete(request: Request): Promise<Response> {
	const { userId } = requireUser();
	const confirm = await readConfirm(request);
	if (confirm === null) return json({ error: "Invalid request body." }, 400);
	let email: string | undefined;
	try {
		const { rows } = await pool().query<{ email: string }>(`SELECT email FROM "user" WHERE id = $1`, [userId]);
		email = rows[0]?.email;
	} catch (error) {
		console.error("[account] reading the account email failed:", error);
		return json({ error: "Service unavailable." }, 503);
	}
	if (!email || !confirmationMatches(confirm, email)) return json({ error: "The confirmation does not match the account email." }, 400);

	try {
		await deleteAccount(userId, { ipHash: hashClientIp(request.headers.get("fly-client-ip")) });
	} catch (error) {
		console.error("[account] deletion failed:", error);
		return json({ error: "Service unavailable." }, 503, { "Set-Cookie": CLEAR_SESSION_COOKIE });
	}
	return json({ deleted: true }, 200, { "Set-Cookie": CLEAR_SESSION_COOKIE });
}

// ── Purge job ───────────────────────────────────────────────────────────────

/** A presigned PUT (≤ 5 min, blobs.ts) issued before the deletion may land
 * after it: a prefix is purged again until this long after the deletion. */
export const PURGE_SETTLE_SECONDS = 360;
/** A claimed purge is retried after this long if its worker dies. */
export const PURGE_CLAIM_SECONDS = 300;
export const PURGE_SWEEP_INTERVAL_MS = 60_000;
export const PURGE_BATCH = 20;

/** Seconds before retry number `attempts + 1`: 30 s doubling, capped at 1 h. */
export function purgeRetryDelaySeconds(attempts: number): number {
	return Math.min(30 * 2 ** Math.min(attempts, 20), 3600);
}

export interface PurgeReport {
	/** Prefixes found empty and removed from the queue. */
	purged: string[];
	/** Prefixes emptied but kept until the settle window ends. */
	settling: string[];
	/** Prefixes whose attempt failed (rescheduled). */
	failed: string[];
}

/** Claim due purges and delete every object under each prefix. */
export async function runPendingPurges(options: { store?: BlobStore; limit?: number; settleSeconds?: number } = {}): Promise<PurgeReport> {
	const store = options.store ?? blobStore();
	const report: PurgeReport = { purged: [], settling: [], failed: [] };
	const { rows } = await pool().query<{ id: string; prefix: string; attempts: number }>("SELECT id, prefix, attempts FROM purge_claim($1, $2)", [options.limit ?? PURGE_BATCH, PURGE_CLAIM_SECONDS]);
	for (const row of rows) {
		try {
			if (!/^(u|exports)\/[A-Za-z0-9_-]{1,128}\/$/.test(row.prefix)) throw new Error("Invalid purge prefix");
			for (const key of await store.list(row.prefix)) {
				if (key.startsWith(row.prefix)) await store.delete(key);
			}
			if ((await store.list(row.prefix)).length > 0) throw new Error("Objects remain under the prefix");
			const done = await pool().query<{ done: boolean }>("SELECT purge_complete($1, $2) AS done", [row.id, options.settleSeconds ?? PURGE_SETTLE_SECONDS]);
			(done.rows[0]?.done ? report.purged : report.settling).push(row.prefix);
		} catch (error) {
			report.failed.push(row.prefix);
			const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
			console.error(`[account] purging ${row.prefix} failed (attempt ${row.attempts + 1}):`, message);
			await pool().query("SELECT purge_failed($1, $2, $3)", [row.id, message, purgeRetryDelaySeconds(row.attempts)]).catch(logged("rescheduling a purge"));
		}
	}
	return report;
}

interface PurgeState { running?: Promise<void>; timer?: ReturnType<typeof setInterval> }
const purgeGlobal = globalThis as typeof globalThis & { __lhHostedPurges?: PurgeState };
const purgeState: PurgeState = purgeGlobal.__lhHostedPurges ??= {};

/** Run the purge job once unless a run is already in progress; resolves when
 * that run ends. Never rejects. */
export function kickPendingPurges(): Promise<void> {
	purgeState.running ??= runPendingPurges()
		.then(() => undefined, (error: unknown) => console.error("[account] the purge job failed:", error))
		.finally(() => { purgeState.running = undefined; });
	return purgeState.running;
}

/** Retry pending purges every minute (unref'd, idempotent). Boot wiring
 * (WS14) should call this so purges left by a crashed machine resume. */
export function startPurgeSweeper(): void {
	if (purgeState.timer) return;
	purgeState.timer = setInterval(() => void kickPendingPurges(), PURGE_SWEEP_INTERVAL_MS);
	purgeState.timer.unref?.();
}

/** Stop the sweeper (tests, shutdown). */
export function stopPurgeSweeper(): void {
	if (purgeState.timer) clearInterval(purgeState.timer);
	purgeState.timer = undefined;
}
