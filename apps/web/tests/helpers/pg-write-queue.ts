/**
 * TEST-ONLY ordered write queue (src/store/pg/types.ts `WriteQueue`) for
 * adapter tests until WS2a's queue lands: each write runs in order, in its
 * own RLS-scoped transaction as the app role, with no lease fence.
 */
import type { TestDb } from "./hosted-pg.ts";
import type { BlobPort, PgWrite, WriteQueue } from "../../src/store/pg/types.ts";

export function testWriteQueue(db: TestDb, userId: string): WriteQueue & { writes: number } {
	let chain: Promise<void> = Promise.resolve();
	let failure: unknown;
	const queue = {
		writes: 0,
		enqueue(write: PgWrite) {
			queue.writes++;
			chain = chain.then(() => db.asUser(userId, write)).catch((error) => { failure ??= error; });
		},
		async flush() {
			await chain;
			if (failure) throw failure;
		},
	};
	return queue;
}

/** A blob port that refuses every call (the auth adapter stores no blobs). */
export const noBlobs: BlobPort = {
	put: async () => { throw new Error("no blobs in this test"); },
	get: async () => { throw new Error("no blobs in this test"); },
	delete: async () => { throw new Error("no blobs in this test"); },
	list: async () => { throw new Error("no blobs in this test"); },
};
