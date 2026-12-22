/**
 * The hosted review ledger (slice L1, server/pg/practice-reviews.ts, table
 * practice_reviews from db/migrations/0800_practice_reviews.sql): events
 * round-trip in order through a reload, a broken row is skipped, RLS keeps
 * users apart, and the store refuses an event that is not valid.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { PracticeEvent } from "@orbitutor/core/practice-ledger";
import { pgPracticeReviewsModule } from "../server/pg/practice-reviews.ts";
import { startTestDb, type TestDb } from "./helpers/hosted-pg.ts";
import { noBlobs, testWriteQueue } from "./helpers/pg-write-queue.ts";

let db: TestDb;
before(async () => { db = await startTestDb(); });
after(async () => { await db?.stop(); });

async function open(userId: string) {
	const snapshot = await db.asUser(userId, (client) => pgPracticeReviewsModule.load(client, userId));
	const queue = testWriteQueue(db, userId);
	return { store: pgPracticeReviewsModule.create(snapshot, { userId, queue, blobs: noBlobs }).practiceReviewStore, queue };
}

const at = new Date(Date.UTC(2026, 11, 1, 9)).toISOString();
const completed = (stepId: string, lessonChatId = "chat_l1"): PracticeEvent => ({ type: "completed", lessonChatId, stepId, at });

describe("pg practice review store", () => {
	it("appends events in order and reads them back after a reload", async () => {
		await db.createUser("ann");
		const first = await open("ann");
		assert.deepEqual(first.store.readEvents(), []);
		const events: PracticeEvent[] = [
			completed("a"),
			{ type: "review", lessonChatId: "chat_l1", stepId: "a", practiceChatId: "chat_p1", grade: "hard", at },
			{ type: "backfill", version: 1, at },
		];
		first.store.appendEvents(events.slice(0, 2));
		first.store.appendEvents(events.slice(2));
		first.store.appendEvents([]);
		assert.deepEqual(first.store.readEvents(), events, "reads come from memory before the flush");
		await first.queue.flush();
		assert.deepEqual((await open("ann")).store.readEvents(), events);
		const rows = await db.ownerPool.query("SELECT type, lesson_chat_id FROM practice_reviews WHERE user_id = 'ann' ORDER BY seq");
		assert.deepEqual(rows.rows, [
			{ type: "completed", lesson_chat_id: "chat_l1" },
			{ type: "review", lesson_chat_id: "chat_l1" },
			{ type: "backfill", lesson_chat_id: null },
		]);
	});

	it("keeps users apart (RLS)", async () => {
		await db.createUser("ben");
		await db.createUser("cat");
		const ben = await open("ben");
		ben.store.appendEvents([completed("b", "chat_ben")]);
		await ben.queue.flush();
		assert.deepEqual((await open("cat")).store.readEvents(), []);
		const seen = await db.asUser("cat", (client) => client.query("SELECT count(*)::int AS n FROM practice_reviews"));
		assert.equal(seen.rows[0].n, 0);
	});

	it("skips and logs a broken row, and keeps the good rows (error state: broken line)", async () => {
		await db.createUser("dan");
		await db.ownerPool.query(`INSERT INTO practice_reviews (user_id, type, lesson_chat_id, json) VALUES ('dan', 'completed', 'chat_x', '{"type":"completed"}'::json)`);
		const good = await open("dan");
		good.store.appendEvents([completed("a", "chat_x")]);
		await good.queue.flush();
		const warnings: string[] = [];
		const original = console.warn;
		console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(" "));
		try {
			assert.deepEqual((await open("dan")).store.readEvents(), [completed("a", "chat_x")]);
		} finally {
			console.warn = original;
		}
		assert.ok(warnings.some((line) => line.includes("skipped 1 broken row")));
	});

	it("refuses an event that is not valid, and writes nothing", async () => {
		await db.createUser("eve");
		const { store, queue } = await open("eve");
		assert.throws(() => store.appendEvents([completed("a"), { type: "completed", lessonChatId: "chat_l1", stepId: "", at }]), /not valid/);
		await queue.flush();
		assert.deepEqual(store.readEvents(), []);
		assert.deepEqual((await open("eve")).store.readEvents(), []);
	});

	it("deletes the rows with the user", async () => {
		await db.createUser("fay");
		const { store, queue } = await open("fay");
		store.appendEvents([completed("a")]);
		await queue.flush();
		await db.ownerPool.query(`DELETE FROM "user" WHERE id = 'fay'`);
		const left = await db.ownerPool.query("SELECT count(*)::int AS n FROM practice_reviews WHERE user_id = 'fay'");
		assert.equal(left.rows[0].n, 0);
	});
});
