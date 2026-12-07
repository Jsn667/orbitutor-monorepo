/**
 * The per-user ordered write-behind queue (WS2a; contract in ./types.ts).
 *
 * Every store mutation updates the user's in-memory snapshot synchronously and
 * enqueues one `PgWrite`. The queue runs writes strictly in enqueue order, in
 * batches: each batch is ONE transaction on the app pool that first scopes RLS
 * to the user (`set_config('app.user_id', $1, true)`), then calls the lease
 * fence, then runs the batch's writes. A batch commits whole or not at all, so
 * Postgres always holds a prefix of the enqueued writes.
 *
 * Writes start promptly: the first enqueue schedules a drain on the microtask
 * queue (no timer), so writes enqueued in the same synchronous section share a
 * batch, and writes enqueued while a batch runs form the next one.
 *
 * Failure is terminal. When a batch fails (a write throws, the fence throws
 * `LeaseLostError`, the connection drops, COMMIT fails) the batch is rolled
 * back, every pending write is dropped, pending and later `flush()` calls
 * reject with that error, and `enqueue()` throws it. The in-memory snapshot no
 * longer matches Postgres, so the owner must drop the user's cache
 * (`onDead`); the next load reads the committed prefix.
 */
import type pg from "pg";
import type { LeaseFence, PgWrite, WriteQueue } from "./types.ts";

export interface WriteQueueOptions {
	pool: pg.Pool;
	userId: string;
	/** The lease epoch this process loaded the user under. */
	epoch: number;
	fence: LeaseFence;
	/** Called once, synchronously, when the queue dies. */
	onDead?: (error: unknown) => void;
}

export interface PgWriteQueue extends WriteQueue {
	/** True once a batch failed; every later call fails with `deadReason`. */
	readonly dead: boolean;
	readonly deadReason: unknown;
	/** Refuse new writes, then resolve once everything queued is committed. */
	close(): Promise<void>;
}

/** Thrown by `enqueue` after `close()`. */
export class WriteQueueClosedError extends Error {
	constructor(readonly userId: string) {
		super("The user's write queue is closed");
		this.name = "WriteQueueClosedError";
	}
}

interface Waiter {
	target: number;
	resolve: () => void;
	reject: (error: unknown) => void;
}

export function createWriteQueue(options: WriteQueueOptions): PgWriteQueue {
	const { pool, userId, epoch, fence, onDead } = options;
	let pending: PgWrite[] = [];
	let enqueued = 0;
	let committed = 0;
	let draining = false;
	let closed = false;
	let failure: { error: unknown } | undefined;
	let waiters: Waiter[] = [];

	function die(error: unknown): void {
		if (failure) return;
		failure = { error };
		pending = [];
		const rejected = waiters;
		waiters = [];
		for (const waiter of rejected) waiter.reject(error);
		onDead?.(error);
	}

	function settle(): void {
		const ready = waiters.filter((w) => w.target <= committed);
		if (ready.length === 0) return;
		waiters = waiters.filter((w) => w.target > committed);
		for (const waiter of ready) waiter.resolve();
	}

	async function runBatch(batch: PgWrite[]): Promise<void> {
		const client = await pool.connect();
		let broken: Error | undefined;
		try {
			await client.query("BEGIN");
			await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
			await fence(client, userId, epoch);
			for (const write of batch) await write(client);
			await client.query("COMMIT");
		} catch (error) {
			await client.query("ROLLBACK").catch((rollbackError: unknown) => {
				broken = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
			});
			throw error;
		} finally {
			// A connection whose rollback failed is not returned to the pool.
			client.release(broken);
		}
	}

	async function drain(): Promise<void> {
		try {
			while (pending.length > 0 && !failure) {
				const batch = pending;
				pending = [];
				const target = committed + batch.length;
				await runBatch(batch);
				committed = target;
				settle();
			}
		} catch (error) {
			die(error);
		} finally {
			draining = false;
		}
	}

	function flush(): Promise<void> {
		if (failure) return Promise.reject(failure.error);
		if (committed >= enqueued) return Promise.resolve();
		const target = enqueued;
		return new Promise<void>((resolve, reject) => waiters.push({ target, resolve, reject }));
	}

	return {
		get dead() { return failure !== undefined; },
		get deadReason() { return failure?.error; },
		enqueue(write) {
			if (failure) throw failure.error;
			if (closed) throw new WriteQueueClosedError(userId);
			pending.push(write);
			enqueued++;
			if (draining) return;
			draining = true;
			queueMicrotask(() => void drain());
		},
		flush,
		close() {
			closed = true;
			return flush();
		},
	};
}
