/**
 * Shared contracts for the hosted Postgres adapters (WS2a, WS2b), the lease
 * (WS3) and the blob store (WS6). Hosted stores keep the synchronous ports of
 * @orbitutor/core/ports: each adapter serves reads from an in-memory snapshot
 * loaded once per user, and every mutation updates that snapshot and enqueues
 * an ordered Postgres write. Callers that must be durable await `flush()`.
 */
import type pg from "pg";

/** One ordered unit of persistence, run inside the queue's transaction. */
export type PgWrite = (client: pg.PoolClient) => Promise<void>;

/** The per-user ordered write-behind queue (implemented by WS2a). */
export interface WriteQueue {
	/** Queue a write; it runs after every write queued before it. */
	enqueue(write: PgWrite): void;
	/** Resolve once everything queued so far is committed; reject if a write
	 * failed or the lease fence refused it (the user's cache is then invalid). */
	flush(): Promise<void>;
}

/** Lease fencing (implemented by WS3). Called inside every write transaction,
 * before the writes; throws `LeaseLostError` when this process no longer holds
 * the user's lease at `epoch`. */
export type LeaseFence = (client: pg.PoolClient, userId: string, epoch: number) => Promise<void>;

export class LeaseLostError extends Error {
	constructor(readonly userId: string) {
		super("lease lost");
		this.name = "LeaseLostError";
	}
}

/** Object storage for one user's blobs (implemented by WS6). Keys are relative
 * to the user's prefix `u/<userId>/`; the implementation adds the prefix. */
export interface BlobPort {
	put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
	get(key: string): Promise<Uint8Array | null>;
	delete(key: string): Promise<void>;
	list(prefix: string): Promise<string[]>;
}

/** What every adapter module (chats, jobs, graph, settings, …) exports. */
export interface PgAdapterModule<TStores, TSnapshot> {
	/** Read the user's rows (inside an RLS-scoped transaction). */
	load(client: pg.PoolClient, userId: string): Promise<TSnapshot>;
	/** Optional async step after the read transaction and before `create`,
	 * outside the transaction (chats: fetch image blobs). */
	hydrate?(snapshot: TSnapshot, blobs: BlobPort): Promise<TSnapshot>;
	/** Build the synchronous stores over the snapshot. */
	create(snapshot: TSnapshot, ctx: AdapterContext): TStores;
}

export interface AdapterContext {
	userId: string;
	queue: WriteQueue;
	blobs: BlobPort;
}
