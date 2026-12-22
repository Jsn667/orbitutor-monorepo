/**
 * The hosted review ledger store from a loaded snapshot (slice L1,
 * server/pg/practice-reviews.ts), with no database: each row is one event,
 * also when its json text spans lines. The Postgres round trip is in
 * pg-practice-reviews.test.ts.
 */
import assert from "node:assert/strict";
import { it } from "node:test";
import { createPgPracticeReviewStore } from "../server/pg/practice-reviews.ts";
import type { AdapterContext } from "../server/pg/types.ts";

const at = new Date(Date.UTC(2026, 11, 1, 9)).toISOString();
const ctx = { userId: "ann", queue: { enqueue() {} }, blobs: {} } as unknown as AdapterContext;

it("reads a row whose json text spans lines as one event", () => {
	const pretty = JSON.stringify({ type: "completed", lessonChatId: "chat_l1", stepId: "a", at }, null, 2);
	const one = JSON.stringify({ type: "completed", lessonChatId: "chat_l1", stepId: "b", at });
	const warn = console.warn;
	console.warn = () => {};
	try {
		const store = createPgPracticeReviewStore({ lines: [pretty, one] }, ctx);
		assert.deepEqual(store.readEvents().map((e) => (e.type === "completed" ? e.stepId : e.type)), ["a", "b"]);
	} finally {
		console.warn = warn;
	}
});
