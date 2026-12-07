/**
 * Per-user leases (WS3; binding parameters in
 * docs/web-app/spikes/ws03-fly-replay.md). One machine process owns a user at
 * a time: it loads the user's data into memory and is the only writer.
 *
 * Table `user_leases(user_id, machine_id, boot_id, epoch, expires_at)`
 * (db/migrations/0500_user_leases.sql). The app role has no privilege on the
 * table; every access goes through SECURITY DEFINER functions (lease_lookup,
 * lease_claim, lease_renew, lease_release, lease_fence), so cross-user lease
 * reads are possible only with those fixed meanings.
 *
 *  - Claim: free, expired, or held by the same machine (restart: same
 *    FLY_MACHINE_ID, new boot_id). Epoch + 1. Never an unexpired lease of
 *    another machine.
 *  - TTL 30 s against the database clock, renewed every 10 s in one statement.
 *  - Self-fence: a user whose last successful renewal is older than 20 s (local
 *    monotonic clock) is no longer served here.
 *  - `leaseFence`: inside every write transaction, `SELECT … FOR SHARE` on
 *    (user, machine, boot, epoch); mismatch ⇒ LeaseLostError.
 *  - Non-owners cache the owner for at most 5 s (or until the lease expires).
 *
 * State lives on globalThis: Next compiles route modules (and proxy.ts)
 * separately, and they must all share one boot id and one lease table.
 */
import { randomUUID } from "node:crypto";
import os from "node:os";
import pg from "pg";
import { LeaseLostError, type LeaseFence } from "../../store/pg/types.ts";

export const LEASE_TTL_MS = 30_000;
export const LEASE_RENEW_INTERVAL_MS = 10_000;
export const LEASE_SELF_FENCE_MS = 20_000;
export const OWNERSHIP_CACHE_MS = 5_000;

/** This process: the Fly machine id plus a random id per boot. */
export interface LeaseIdentity {
	machineId: string;
	bootId: string;
}

/** A lease row as the database sees it now. */
export interface LeaseRow {
	machineId: string;
	bootId: string;
	epoch: number;
	/** expires_at > now() on the database clock. */
	live: boolean;
	/** Milliseconds until expiry on the database clock (0 when expired). */
	remainingMs: number;
}

export interface ClaimResult {
	claimed: boolean;
	/** The lease after the call: ours when claimed, else the holder's. */
	lease: LeaseRow;
}

/** Anything that can run a query (a Pool or a PoolClient). */
export type Queryable = Pick<pg.Pool, "query">;

interface RawLease {
	machine_id: string;
	boot_id: string;
	epoch: string | number;
	live: boolean;
	remaining_ms: string | number;
}

function toLease(row: RawLease): LeaseRow {
	return { machineId: row.machine_id, bootId: row.boot_id, epoch: Number(row.epoch), live: row.live, remainingMs: Number(row.remaining_ms) };
}

// ─── SQL (one statement each) ───────────────────────────────────────────────

export async function lookupLease(db: Queryable, userId: string): Promise<LeaseRow | null> {
	const { rows } = await db.query<RawLease>("SELECT * FROM lease_lookup($1)", [userId]);
	return rows[0] ? toLease(rows[0]) : null;
}

export async function claimLease(db: Queryable, userId: string, me: LeaseIdentity, ttlMs = LEASE_TTL_MS): Promise<ClaimResult> {
	const { rows } = await db.query<RawLease & { claimed: boolean }>("SELECT * FROM lease_claim($1, $2, $3, $4)", [userId, me.machineId, me.bootId, ttlMs]);
	const row = rows[0];
	if (!row) throw new Error("lease_claim returned no row");
	return { claimed: row.claimed, lease: toLease(row) };
}

export interface HeldLease {
	userId: string;
	epoch: number;
}

/** Renew the listed leases; returns the users still held (others are lost). */
export async function renewLeases(db: Queryable, me: LeaseIdentity, held: HeldLease[], ttlMs = LEASE_TTL_MS): Promise<Set<string>> {
	if (held.length === 0) return new Set();
	const { rows } = await db.query<{ lease_renew: string }>("SELECT lease_renew FROM lease_renew($1, $2, $3::text[], $4::bigint[], $5)", [me.machineId, me.bootId, held.map((h) => h.userId), held.map((h) => String(h.epoch)), ttlMs]);
	return new Set(rows.map((r) => r.lease_renew));
}

/** Release the listed leases (expires_at = now()); returns the users released. */
export async function releaseLeases(db: Queryable, me: LeaseIdentity, held: HeldLease[]): Promise<Set<string>> {
	if (held.length === 0) return new Set();
	const { rows } = await db.query<{ lease_release: string }>("SELECT lease_release FROM lease_release($1, $2, $3::text[], $4::bigint[])", [me.machineId, me.bootId, held.map((h) => h.userId), held.map((h) => String(h.epoch))]);
	return new Set(rows.map((r) => r.lease_release));
}

/** A LeaseFence for `me`. Must run inside the user's write transaction with
 * `app.user_id` already set (the SQL function refuses otherwise). On a stale
 * epoch it calls `onLost` (after the throw, never awaited) and throws. */
export function createLeaseFence(me: () => LeaseIdentity, onLost?: (userId: string, epoch: number) => void): LeaseFence {
	return async (client, userId, epoch) => {
		const { machineId, bootId } = me();
		const { rows } = await client.query<{ held: boolean }>("SELECT lease_fence($1, $2, $3, $4::bigint) AS held", [userId, machineId, bootId, String(epoch)]);
		if (rows[0]?.held === true) return;
		if (onLost) setImmediate(() => onLost(userId, epoch));
		throw new LeaseLostError(userId);
	};
}

// ─── process identity and pool ──────────────────────────────────────────────

interface LeaseGlobal {
	__lhHostedLease?: { bootId: string; pool?: pg.Pool; onLost?: (userId: string, epoch: number) => void };
}
const leaseGlobal = (globalThis as typeof globalThis & LeaseGlobal).__lhHostedLease ??= { bootId: randomUUID() };

/** This process's identity. `FLY_MACHINE_ID` is required in production; in
 * development a single local instance without it uses `local-<hostname>`. */
export function processIdentity(): LeaseIdentity {
	const fly = process.env.FLY_MACHINE_ID;
	if (fly) return { machineId: fly, bootId: leaseGlobal.bootId };
	if (process.env.NODE_ENV === "production") throw new Error("FLY_MACHINE_ID is not set");
	return { machineId: `local-${os.hostname()}`, bootId: leaseGlobal.bootId };
}

/** Use `pool` for lease queries (the app role). Tests and the hosted pool
 * owner call this; without it the first query opens a pool on DATABASE_URL. */
export function configureLeasePool(pool: pg.Pool | undefined): void {
	leaseGlobal.pool = pool;
}

export function leasePool(): pg.Pool {
	if (leaseGlobal.pool) return leaseGlobal.pool;
	const url = process.env.DATABASE_URL;
	if (!url) throw new Error("DATABASE_URL is not set");
	leaseGlobal.pool = new pg.Pool({ connectionString: url, max: 4 });
	return leaseGlobal.pool;
}

/** Who drops a user's cache when the fence refuses a write (ownership.ts). */
export function setLeaseLostHandler(handler: ((userId: string, epoch: number) => void) | undefined): void {
	leaseGlobal.onLost = handler;
}

/** The process's write fence (LeaseFence, src/store/pg/types.ts): WS2's write
 * queue calls it first in every write transaction, after `app.user_id` is
 * set. A stale epoch throws LeaseLostError and drops the user here. */
export const leaseFence: LeaseFence = createLeaseFence(processIdentity, (userId, epoch) => leaseGlobal.onLost?.(userId, epoch));

// ─── the lease table of this process ────────────────────────────────────────

/** A clock in milliseconds (monotonic in production; fake in tests). */
export type Clock = () => number;
export const monotonicClock: Clock = () => performance.now();

export interface LocalLease {
	epoch: number;
	/** Clock time of the last successful claim or renewal. */
	renewedAt: number;
}

interface CachedOwner {
	machineId: string;
	epoch: number;
	validUntil: number;
}

export interface LeaseTableOptions {
	db: () => Queryable;
	identity: () => LeaseIdentity;
	clock?: Clock;
	/** Called for each user whose lease this process lost (renewal refused, or
	 * self-fence after a failed renewal). */
	onLost?: (userId: string, epoch: number) => void;
}

/** The leases this process holds and the owners it has seen. Pure state plus
 * the SQL above; ownership.ts adds request routing and user loading. */
export class LeaseTable {
	readonly held = new Map<string, LocalLease>();
	private readonly owners = new Map<string, CachedOwner>();
	private timer: ReturnType<typeof setInterval> | undefined;
	private renewing: Promise<void> | undefined;
	readonly clock: Clock;

	constructor(private readonly options: LeaseTableOptions) {
		this.clock = options.clock ?? monotonicClock;
	}

	get identity(): LeaseIdentity {
		return this.options.identity();
	}

	/** The local lease when this process holds it and renewed it within 20 s. */
	fresh(userId: string): LocalLease | undefined {
		const lease = this.held.get(userId);
		if (!lease) return undefined;
		return this.clock() - lease.renewedAt <= LEASE_SELF_FENCE_MS ? lease : undefined;
	}

	/** True when this process holds the user but its renewal is over 20 s old. */
	selfFenced(userId: string): boolean {
		const lease = this.held.get(userId);
		return lease !== undefined && this.clock() - lease.renewedAt > LEASE_SELF_FENCE_MS;
	}

	/** The owner seen within the last 5 s, unless its lease has expired since. */
	cachedOwner(userId: string): CachedOwner | undefined {
		const entry = this.owners.get(userId);
		if (!entry) return undefined;
		if (this.clock() >= entry.validUntil) {
			this.owners.delete(userId);
			return undefined;
		}
		return entry;
	}

	invalidate(userId: string): void {
		this.owners.delete(userId);
	}

	/** One indexed read; remembers a live foreign owner for ≤ 5 s. */
	async lookup(userId: string): Promise<LeaseRow | null> {
		const row = await lookupLease(this.options.db(), userId);
		this.remember(userId, row);
		return row;
	}

	private remember(userId: string, row: LeaseRow | null): void {
		const me = this.identity;
		if (row && row.live && !(row.machineId === me.machineId)) {
			this.owners.set(userId, { machineId: row.machineId, epoch: row.epoch, validUntil: this.clock() + Math.min(OWNERSHIP_CACHE_MS, row.remainingMs) });
		} else {
			this.owners.delete(userId);
		}
	}

	async claim(userId: string): Promise<ClaimResult> {
		const result = await claimLease(this.options.db(), userId, this.identity);
		if (result.claimed) {
			this.held.set(userId, { epoch: result.lease.epoch, renewedAt: this.clock() });
			this.owners.delete(userId);
		} else {
			this.remember(userId, result.lease);
		}
		return result;
	}

	/** Forget a held lease locally (no SQL). */
	forget(userId: string): LocalLease | undefined {
		const lease = this.held.get(userId);
		this.held.delete(userId);
		return lease;
	}

	/** Release the listed users' leases (expires_at = now()) and forget them. */
	async release(userIds: string[]): Promise<Set<string>> {
		const held: HeldLease[] = [];
		for (const userId of userIds) {
			const lease = this.held.get(userId);
			if (lease) held.push({ userId, epoch: lease.epoch });
		}
		for (const { userId } of held) this.held.delete(userId);
		return releaseLeases(this.options.db(), this.identity, held);
	}

	/** Renew every held lease once. Users the database no longer gives us are
	 * lost; if the renewal fails, users whose last renewal is over 20 s old
	 * fence themselves. Concurrent calls share one renewal. */
	renewAll(): Promise<void> {
		this.renewing ??= this.renewOnce().finally(() => (this.renewing = undefined));
		return this.renewing;
	}

	private async renewOnce(): Promise<void> {
		const held = [...this.held].map(([userId, lease]) => ({ userId, epoch: lease.epoch }));
		if (held.length === 0) return;
		const startedAt = this.clock();
		let renewed: Set<string>;
		try {
			renewed = await renewLeases(this.options.db(), this.identity, held);
		} catch (error) {
			console.error("[lease] renewal failed:", error);
			for (const userId of [...this.held.keys()]) if (this.selfFenced(userId)) this.lose(userId);
			return;
		}
		for (const { userId, epoch } of held) {
			const lease = this.held.get(userId);
			if (!lease || lease.epoch !== epoch) continue; // re-claimed or dropped meanwhile
			if (renewed.has(userId)) lease.renewedAt = startedAt;
			else this.lose(userId);
		}
	}

	private lose(userId: string): void {
		const lease = this.forget(userId);
		if (lease) this.options.onLost?.(userId, lease.epoch);
	}

	/** Renew every 10 s (unref'd timer). */
	startRenewing(): void {
		if (this.timer) return;
		this.timer = setInterval(() => void this.renewAll(), LEASE_RENEW_INTERVAL_MS);
		this.timer.unref?.();
	}

	stopRenewing(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
	}
}
