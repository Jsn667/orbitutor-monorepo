/**
 * GET /api/practice/steps?lesson=<chatId> (src/routes/practice/steps.ts):
 * the steps of one lesson for the strength ring, and its error answers.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import type { LhMessage } from "@orbitutor/core/native-messages";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-practice-route-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const { GET } = await import("#server/routes/practice/steps.ts");
const { chatStore } = await import("#server/store/chats.ts");
const { PRACTICE_LEDGER_FILE } = await import("#server/store/practice-reviews.ts");
const { configureOwnershipGates } = await import("#server/server/ownership-gates.ts");

const call = (query: string) => GET(new Request(`http://localhost/api/practice/steps${query}`));
const T0 = Date.UTC(2026, 11, 1, 9);
const quiz = (nodeId: string, timestamp: number, id: string) =>
	({ id, role: "assistant", timestamp, content: [{ type: "toolCall", id: `c-${id}`, name: "quiz", arguments: { nodeId } }] }) as unknown as LhMessage;

function lesson(): string {
	const record = chatStore.createChat("Lesson");
	chatStore.saveTree(record.id, { nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }], edges: [], version: 1 });
	chatStore.saveMessages(record.id, [quiz("a", T0, "m1"), quiz("b", T0 + 1000, "m2")]);
	return record.id;
}

describe("GET /api/practice/steps", () => {
	it("gives the complete steps of the lesson (an old lesson, through the backfill)", async () => {
		const id = lesson();
		const res = await call(`?lesson=${id}`);
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.lessonChatId, id);
		assert.deepEqual(body.steps.map((s: { stepId: string; level: string }) => [s.stepId, s.level]), [["a", "new"]]);
		assert.equal(body.steps[0].dueAt, new Date(T0 + 1000 + 24 * 3600 * 1000).toISOString());
	});

	it("answers 400 without a lesson id or with a bad one (error state: bad query)", async () => {
		for (const query of ["", "?lesson=", "?lesson=..%2Fsecrets", "?lesson=a%20b"]) {
			const res = await call(query);
			assert.equal(res.status, 400, query);
			assert.deepEqual(await res.json(), { error: "The lesson id is missing or not valid." });
		}
	});

	it("answers 404 for a lesson that does not exist (error state: deleted lesson)", async () => {
		const res = await call("?lesson=chat_missing");
		assert.equal(res.status, 404);
		assert.deepEqual(await res.json(), { error: "The lesson does not exist." });
	});

	it("answers the ownership gate's 404 for another user's lesson (web app)", async () => {
		const id = lesson();
		configureOwnershipGates({
			foreignChat: (_chatId, body) => Response.json(body, { status: 404 }),
			foreignFolder: () => undefined,
			activityTargetOwned: () => true,
		});
		try {
			const res = await call(`?lesson=${id}`);
			assert.equal(res.status, 404);
			assert.deepEqual(await res.json(), { error: "The lesson does not exist." });
		} finally {
			configureOwnershipGates(undefined);
		}
	});

	it("answers 500 with a clear message when the ledger cannot be read (error state: read failure)", async () => {
		const id = lesson();
		fs.rmSync(PRACTICE_LEDGER_FILE, { force: true });
		fs.mkdirSync(PRACTICE_LEDGER_FILE, { recursive: true });
		const original = console.error;
		console.error = () => {};
		try {
			const res = await call(`?lesson=${id}`);
			assert.equal(res.status, 500);
			assert.deepEqual(await res.json(), { error: "The practice data could not be read." });
		} finally {
			console.error = original;
			fs.rmSync(PRACTICE_LEDGER_FILE, { recursive: true, force: true });
		}
	});
});
