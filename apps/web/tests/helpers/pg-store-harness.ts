/**
 * Test-only wiring for the hosted Postgres adapters (src/store/pg/*): a
 * serial WriteQueue (each PgWrite runs in its own RLS-scoped transaction via
 * startTestDb().asUser, one after another) and a loader that builds a user's
 * stores from one or more PgAdapterModules and can reload them from the
 * database. WS2a ships the real queue (epoch fencing, batching); this one
 * only keeps the contract: ordered writes, flush() rejects after a failure.
 */
import type { BlobPort, PgAdapterModule, WriteQueue } from "../../src/store/pg/types.ts";
import type { TestDb } from "./hosted-pg.ts";

export function serialWriteQueue(db: TestDb, userId: string): WriteQueue {
	let tail: Promise<void> = Promise.resolve();
	let failure: unknown = null;
	return {
		enqueue(write) {
			tail = tail.then(async () => {
				if (failure !== null) return;
				try {
					await db.asUser(userId, write);
				} catch (error) {
					failure = error;
				}
			});
		},
		async flush() {
			await tail;
			if (failure !== null) throw failure;
		},
	};
}

/** The adapters under test never touch blobs. */
export const noBlobs: BlobPort = {
	put: () => Promise.reject(new Error("no blobs in this test")),
	get: () => Promise.reject(new Error("no blobs in this test")),
	delete: () => Promise.reject(new Error("no blobs in this test")),
	list: () => Promise.reject(new Error("no blobs in this test")),
};

type AnyModule = PgAdapterModule<any, any>;
type StoresOf<M> = M extends PgAdapterModule<infer S, any> ? S : never;
type UnionToIntersection<U> = (U extends unknown ? (u: U) => void : never) extends (i: infer I) => void ? I : never;
export type MergedStores<Ms extends readonly AnyModule[]> = UnionToIntersection<StoresOf<Ms[number]>>;

export interface PgUserStores<S> {
	userId: string;
	queue: WriteQueue;
	/** The current stores (replaced by reload()). */
	readonly stores: S;
	/** Flush, then load the user's rows again and rebuild the stores: what a
	 * new machine taking the lease would see. */
	reload(): Promise<void>;
}

/** Create the user (if needed) and load their stores from `modules`. */
export async function openPgUserStores<Ms extends readonly AnyModule[]>(db: TestDb, modules: Ms, userId: string): Promise<PgUserStores<MergedStores<Ms>>> {
	await db.createUser(userId);
	const queue = serialWriteQueue(db, userId);
	const build = async () => {
		const snapshots = await db.asUser(userId, async (client) => {
			const out: unknown[] = [];
			for (const adapter of modules) out.push(await adapter.load(client, userId));
			return out;
		});
		// One context per load, shared by every module, as the loader does.
		const ctx = { userId, queue, blobs: noBlobs };
		return Object.assign({}, ...modules.map((adapter, i) => adapter.create(snapshots[i], ctx))) as MergedStores<Ms>;
	};
	let stores = await build();
	return {
		userId,
		queue,
		get stores() {
			return stores;
		},
		async reload() {
			await queue.flush();
			stores = await build();
		},
	};
}
