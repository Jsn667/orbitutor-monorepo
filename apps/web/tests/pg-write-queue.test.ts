/**
 * The per-user write-behind queue (src/store/pg/write-queue.ts) on a
 * throwaway Postgres: ordering, prompt start, flush semantics, lease fencing,
 * a crash mid-batch, and RLS keeping users apart.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type pg from "pg";
import { startTestDb, type TestDb } from "./helpers/hosted-pg.ts";
import { createWriteQueue } from "../src/store/pg/write-queue.ts";
import { LeaseLostError, type LeaseFence, type PgWrite } from "../src/store/pg/types.ts";

let db: TestDb;
before(async () => {
	db = await startTestDb();
	await db.ownerPool.query(`CREATE TABLE queue_probe (user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE, n int NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp())`);
	await db.ownerPool.query("ALTER TABLE queue_probe ENABLE ROW LEVEL SECURITY");
	await db.ownerPool.query("CREATE POLICY queue_probe_own_rows ON queue_probe USING (user_id = current_setting('app.user_id', true))");
	for (const user of ["alice", "bob", "carol", "dave", "erin", "frank", "grace"]) await db.createUser(user);
});
after(async () => { await db?.stop(); });

const openFence: LeaseFence = async () => {};
const insert = (userId: string, n: number): PgWrite => async (client) => { await client.query("INSERT INTO queue_probe (user_id, n) VALUES ($1, $2)", [userId, n]); };
const committed = async (userId: string) => (await db.ownerPool.query<{ n: number }>("SELECT n FROM queue_probe WHERE user_id = $1 ORDER BY at, n", [userId])).rows.map((r) => r.n);
function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => { resolve = r; });
	return { promise, resolve };
}

describe("write queue", () => {
	it("runs writes in enqueue order across batches and flush waits for them", async () => {
		const batches: number[] = [];
		let batch = 0;
		const fence: LeaseFence = async () => { batches.push(++batch); };
		const counted = createWriteQueue({ pool: db.appPool, userId: "alice", epoch: 1, fence });
		for (let n = 1; n <= 5; n++) counted.enqueue(insert("alice", n));
		await counted.flush();
		for (let n = 6; n <= 8; n++) counted.enqueue(insert("alice", n));
		await counted.flush();
		assert.deepEqual(await committed("alice"), [1, 2, 3, 4, 5, 6, 7, 8]);
		assert.deepEqual(batches, [1, 2], "writes of one synchronous section share a transaction");
	});

	it("starts writing promptly without a flush", async () => {
		const queue = createWriteQueue({ pool: db.appPool, userId: "bob", epoch: 1, fence: openFence });
		const started = deferred();
		queue.enqueue(async (client) => { started.resolve(); await insert("bob", 1)(client); });
		await Promise.race([started.promise, new Promise((_, reject) => setTimeout(() => reject(new Error("the write never started")), 2000))]);
		await queue.flush();
		assert.deepEqual(await committed("bob"), [1]);
	});

	it("flush resolves once the writes queued before it commit, not later ones", async () => {
		const queue = createWriteQueue({ pool: db.appPool, userId: "carol", epoch: 1, fence: openFence });
		const firstEntered = deferred();
		const releaseFirst = deferred();
		const releaseSecond = deferred();
		queue.enqueue(async (client) => { firstEntered.resolve(); await releaseFirst.promise; await insert("carol", 1)(client); });
		await firstEntered.promise;
		const firstFlush = queue.flush();
		queue.enqueue(async (client) => { await releaseSecond.promise; await insert("carol", 2)(client); });
		const secondFlush = queue.flush();
		let secondDone = false;
		void secondFlush.then(() => { secondDone = true; });
		releaseFirst.resolve();
		await firstFlush;
		assert.deepEqual(await committed("carol"), [1]);
		assert.equal(secondDone, false);
		releaseSecond.resolve();
		await secondFlush;
		assert.deepEqual(await committed("carol"), [1, 2]);
		await queue.flush();
	});

	it("runs the fence inside the RLS-scoped transaction with the user and epoch, before the writes", async () => {
		const seen: { userId: string; epoch: number; setting: string; rows: number }[] = [];
		const fence: LeaseFence = async (client, userId, epoch) => {
			const setting = (await client.query<{ s: string }>("SELECT current_setting('app.user_id', true) AS s")).rows[0]!.s;
			const rows = (await client.query("SELECT 1 FROM queue_probe WHERE user_id = $1", [userId])).rows.length;
			seen.push({ userId, epoch, setting, rows });
		};
		const queue = createWriteQueue({ pool: db.appPool, userId: "dave", epoch: 7, fence });
		queue.enqueue(insert("dave", 1));
		await queue.flush();
		assert.deepEqual(seen, [{ userId: "dave", epoch: 7, setting: "dave", rows: 0 }]);
	});

	it("a refusing fence kills the queue: nothing commits, flush rejects, enqueue throws, owner told once", async () => {
		const deaths: unknown[] = [];
		let refuse = false;
		const fence: LeaseFence = async (_client, userId) => { if (refuse) throw new LeaseLostError(userId); };
		const queue = createWriteQueue({ pool: db.appPool, userId: "erin", epoch: 3, fence, onDead: (error) => deaths.push(error) });
		queue.enqueue(insert("erin", 1));
		await queue.flush();
		refuse = true;
		queue.enqueue(insert("erin", 2));
		queue.enqueue(insert("erin", 3));
		await assert.rejects(queue.flush(), LeaseLostError);
		await assert.rejects(queue.flush(), LeaseLostError, "every later flush rejects too");
		assert.throws(() => queue.enqueue(insert("erin", 4)), LeaseLostError);
		assert.equal(queue.dead, true);
		assert.equal(deaths.length, 1);
		assert.ok(deaths[0] instanceof LeaseLostError);
		assert.deepEqual(await committed("erin"), [1]);
	});

	it("a crash mid-batch leaves only the committed prefix and drops the rest", async () => {
		const queue = createWriteQueue({ pool: db.appPool, userId: "frank", epoch: 1, fence: openFence });
		queue.enqueue(insert("frank", 1));
		queue.enqueue(insert("frank", 2));
		await queue.flush();
		const ranAfterCrash: number[] = [];
		queue.enqueue(insert("frank", 3));
		queue.enqueue(async () => { throw new Error("machine fell over"); });
		queue.enqueue(async (client) => { ranAfterCrash.push(5); await insert("frank", 5)(client); });
		await assert.rejects(queue.flush(), /machine fell over/);
		assert.deepEqual(await committed("frank"), [1, 2], "the failed batch rolled back whole");
		assert.deepEqual(ranAfterCrash, []);
		assert.throws(() => queue.enqueue(insert("frank", 6)), /machine fell over/);
	});

	it("the connection is released after failures (the pool keeps serving)", async () => {
		for (let i = 0; i < 12; i++) {
			const queue = createWriteQueue({ pool: db.appPool, userId: "grace", epoch: 1, fence: openFence });
			queue.enqueue(async () => { throw new Error("boom"); });
			await assert.rejects(queue.flush(), /boom/);
		}
		const queue = createWriteQueue({ pool: db.appPool, userId: "grace", epoch: 1, fence: openFence });
		queue.enqueue(insert("grace", 1));
		await queue.flush();
		assert.deepEqual(await committed("grace"), [1]);
	});

	it("close refuses new writes after draining the queued ones", async () => {
		const queue = createWriteQueue({ pool: db.appPool, userId: "grace", epoch: 1, fence: openFence });
		queue.enqueue(insert("grace", 2));
		await queue.close();
		assert.deepEqual(await committed("grace"), [1, 2]);
		assert.throws(() => queue.enqueue(insert("grace", 3)), /closed/);
	});

	it("RLS: a user's queue sees only their rows and cannot write another user's", async () => {
		const visible: number[][] = [];
		const queue = createWriteQueue({ pool: db.appPool, userId: "alice", epoch: 1, fence: openFence });
		queue.enqueue(async (client: pg.PoolClient) => {
			visible.push((await client.query<{ n: number }>("SELECT n FROM queue_probe ORDER BY n")).rows.map((r) => r.n));
			const others = await client.query("SELECT 1 FROM queue_probe WHERE user_id <> 'alice'");
			assert.equal(others.rows.length, 0);
		});
		await queue.flush();
		assert.deepEqual(visible, [[1, 2, 3, 4, 5, 6, 7, 8]]);
		queue.enqueue(insert("bob", 99));
		await assert.rejects(queue.flush(), /row-level security/);
		assert.deepEqual(await committed("bob"), [1]);
	});
});
