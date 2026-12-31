/**
 * GET /api/practice/due (src/routes/practice/due.ts) and its service: the due
 * steps of all lessons from one ledger read, and the error states of slice L3.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, afterEach, describe, it, mock } from "node:test";
import type { LhMessage } from "@orbitutor/core/native-messages";
import type { ChatStore, PracticeReviewStore } from "@orbitutor/core/ports";
import { DAY_MS } from "@orbitutor/core/practice-ledger";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-practice-due-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const { GET } = await import("#server/routes/practice/due.ts");
const { duePracticeSteps } = await import("#server/server/practice.ts");
const { chatStore } = await import("#server/store/chats.ts");
const { PRACTICE_LEDGER_FILE, practiceReviewStore } = await import("#server/store/practice-reviews.ts");

const NOW = Date.now();
const quiz = (nodeId: string, timestamp: number, id: string) =>
	({ id, role: "assistant", timestamp, content: [{ type: "toolCall", id: `c-${id}`, name: "quiz", arguments: { nodeId } }] }) as unknown as LhMessage;

/** A lesson that moved past step a at `completedAt`. */
function lesson(title: string, completedAt: number): string {
	const record = chatStore.createChat(title);
	chatStore.saveTree(record.id, { nodes: [{ id: "a", title: "Step A" }, { id: "b", title: "Step B" }], edges: [], version: 1 });
	chatStore.saveMessages(record.id, [quiz("a", completedAt - 1000, "m1"), quiz("b", completedAt, "m2")]);
	return record.id;
}

const steps = async () => ((await (await GET()).json()) as { steps: { lessonChatId: string; stepId: string }[] }).steps;

afterEach(() => {
	mock.restoreAll();
	syncBuiltinESMExports();
	for (const chat of chatStore.listChats()) chatStore.deleteChat(chat.id);
	fs.rmSync(PRACTICE_LEDGER_FILE, { recursive: true, force: true });
});

describe("GET /api/practice/due", () => {
	it("gives the due steps of all lessons, most overdue first (old lessons through the backfill)", async () => {
		const newer = lesson("Newer", NOW - 3 * DAY_MS);
		const older = lesson("Older", NOW - 9 * DAY_MS);
		const res = await GET();
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), {
			steps: [
				{ lessonChatId: older, lessonTitle: "Older", stepId: "a", stepTitle: "Step A", level: "new", dueAt: new Date(NOW - 8 * DAY_MS).toISOString(), sessions: 0 },
				{ lessonChatId: newer, lessonTitle: "Newer", stepId: "a", stepTitle: "Step A", level: "new", dueAt: new Date(NOW - 2 * DAY_MS).toISOString(), sessions: 0 },
			],
		});
	});

	it("drops a step after its practice", async () => {
		const id = lesson("Lesson", NOW - 3 * DAY_MS);
		assert.equal((await steps()).length, 1);
		practiceReviewStore.appendEvents([{ type: "review", lessonChatId: id, stepId: "a", practiceChatId: "p", grade: "good", at: new Date(NOW).toISOString() }]);
		assert.deepEqual(await steps(), []);
	});

	it("drops the steps of a deleted lesson and keeps the others (error state: deleted lesson)", async () => {
		const gone = lesson("Gone", NOW - 3 * DAY_MS);
		const kept = lesson("Kept", NOW - 2 * DAY_MS);
		assert.equal((await steps()).length, 2);
		chatStore.deleteChat(gone);
		assert.deepEqual((await steps()).map((s) => s.lessonChatId), [kept]);
		assert.match(fs.readFileSync(PRACTICE_LEDGER_FILE, "utf8"), new RegExp(gone), "the ledger keeps the lines");
	});

	it("drops a step that a new plan does not have (error state: the plan changed)", async () => {
		const id = lesson("Lesson", NOW - 3 * DAY_MS);
		assert.equal((await steps()).length, 1);
		chatStore.saveTree(id, { nodes: [{ id: "b", title: "Step B" }], edges: [], version: 2 });
		assert.deepEqual(await steps(), []);
	});

	it("skips a broken ledger line and gives the steps of the good lines (error state: broken line)", async () => {
		const id = lesson("Lesson", NOW - 3 * DAY_MS);
		await steps();
		fs.appendFileSync(PRACTICE_LEDGER_FILE, '{"type":"review","lesson\n');
		const warn = mock.method(console, "warn", () => {});
		assert.deepEqual((await steps()).map((s) => s.lessonChatId), [id]);
		assert.match(String(warn.mock.calls[0]?.arguments[0]), /skipped 1 broken line/);
	});

	it("answers 500 with a clear message when the ledger cannot be read (error state: read failure)", async () => {
		fs.mkdirSync(PRACTICE_LEDGER_FILE, { recursive: true });
		mock.method(console, "error", () => {});
		const res = await GET();
		assert.equal(res.status, 500);
		assert.deepEqual(await res.json(), { error: "The practice data could not be read." });
	});
});

describe("the lessons of GET /api/practice/due", () => {
	it("reads a lesson file again only after it changed", async () => {
		const first = lesson("First", NOW - 3 * DAY_MS);
		const second = lesson("Second", NOW - 2 * DAY_MS);
		await steps();
		const read = mock.method(fs, "readFileSync");
		syncBuiltinESMExports(); // the store imports `* as fs`
		const lessonReads = () => read.mock.calls.map((c) => path.basename(String(c.arguments[0]))).filter((name) => name.startsWith("chat_"));
		assert.deepEqual((await steps()).map((s) => s.lessonChatId), [first, second]);
		assert.deepEqual(lessonReads(), []);
		chatStore.renameChat(second, "New name");
		read.mock.resetCalls();
		const res = (await (await GET()).json()) as { steps: { lessonTitle: string }[] };
		assert.deepEqual(res.steps.map((s) => s.lessonTitle), ["First", "New name"]);
		assert.deepEqual(lessonReads(), [`${second}.json`]);
	});

	it("skips a lesson file that is not valid, and logs it one time (error state: corrupt lesson)", async () => {
		const bad = lesson("Bad", NOW - 3 * DAY_MS);
		const good = lesson("Good", NOW - 2 * DAY_MS);
		await steps();
		fs.writeFileSync(path.join(process.env.LH_DATA_DIR!, "chats", `${bad}.json`), "{ not json");
		const error = mock.method(console, "error", () => {});
		assert.deepEqual((await steps()).map((s) => s.lessonChatId), [good]);
		await steps();
		assert.equal(error.mock.callCount(), 1);
		assert.match(String(error.mock.calls[0]?.arguments[0]), new RegExp(`${bad}.*cannot be read`));
	});

	it("shows a lesson again after one failed read of a good file", async () => {
		const id = lesson("Lesson", NOW - 3 * DAY_MS);
		await steps();
		chatStore.renameChat(id, "New name");
		const error = mock.method(console, "error", () => {});
		const realRead = fs.readFileSync;
		const read = mock.method(fs, "readFileSync", ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
			if (String(file).endsWith(`${id}.json`)) throw Object.assign(new Error("too many open files"), { code: "EMFILE" });
			return (realRead as (...args: unknown[]) => unknown)(file, ...rest);
		}) as typeof fs.readFileSync);
		syncBuiltinESMExports();
		assert.deepEqual(await steps(), []);
		await steps();
		assert.equal(error.mock.callCount(), 1);
		read.mock.restore();
		syncBuiltinESMExports();
		assert.deepEqual((await steps()).map((s) => s.lessonChatId), [id]);
	});

	for (const nodes of [5, [null]])
		it(`skips only the lesson with the plan nodes ${JSON.stringify(nodes)} (error state: bad plan)`, async () => {
			const bad = lesson("Bad", NOW - 3 * DAY_MS);
			const good = lesson("Good", NOW - 2 * DAY_MS);
			await steps();
			chatStore.saveTree(bad, { nodes, edges: [], version: 2 } as never);
			const error = mock.method(console, "error", () => {});
			assert.deepEqual((await steps()).map((s) => s.lessonChatId), [good]);
			assert.match(String(error.mock.calls[0]?.arguments[0]), new RegExp(`skipped lesson ${bad}:`));
		});
});

describe("GET /api/practice/due with no ledger", () => {
	it("gives an empty list when there are no lessons and no ledger file", async () => {
		assert.ok(!fs.existsSync(PRACTICE_LEDGER_FILE));
		const res = await GET();
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { steps: [] });
	});

	it("finds the old lessons when the ledger file is empty", async () => {
		const id = lesson("Lesson", NOW - 3 * DAY_MS);
		fs.mkdirSync(path.dirname(PRACTICE_LEDGER_FILE), { recursive: true });
		fs.writeFileSync(PRACTICE_LEDGER_FILE, "");
		assert.deepEqual((await steps()).map((s) => s.lessonChatId), [id]);
	});
});

describe("duePracticeSteps", () => {
	const at = (ms: number) => new Date(ms).toISOString();
	const record = (id: string) => ({ id, title: id, tree: { nodes: [{ id: "a", title: "A" }], edges: [], version: 1 } });

	function fakes(getChat: (id: string) => unknown) {
		const reads: string[] = [];
		let ledgerReads = 0;
		const store = {
			readEvents: () => {
				ledgerReads += 1;
				return [
					{ type: "completed", lessonChatId: "due", stepId: "a", at: at(NOW - 5 * DAY_MS) },
					{ type: "completed", lessonChatId: "due2", stepId: "a", at: at(NOW - 4 * DAY_MS) },
					{ type: "completed", lessonChatId: "later", stepId: "a", at: at(NOW + 9 * DAY_MS) },
					{ type: "backfill", version: 1, at: at(NOW) },
				];
			},
			appendEvents: () => assert.fail("a read must not write"),
		} as PracticeReviewStore;
		const chats = {
			getLesson: (id: string) => {
				reads.push(id);
				return getChat(id);
			},
			getChat: () => assert.fail("the due list must not read a whole record"),
			listChats: () => assert.fail("the due list must not read every chat"),
		} as unknown as ChatStore;
		return { store, chats, reads, ledgerReads: () => ledgerReads };
	}

	it("reads the ledger one time, and only the lessons with a due step", () => {
		const f = fakes(record);
		assert.deepEqual(duePracticeSteps(f.store, f.chats, NOW).steps.map((s) => s.lessonChatId), ["due", "due2"]);
		assert.equal(f.ledgerReads(), 1);
		assert.deepEqual(f.reads, ["due", "due2"]);
	});

	it("gives the steps of the ledger when the backfill cannot be written", () => {
		const error = mock.method(console, "error", () => {});
		const events = [{ type: "completed", lessonChatId: "due", stepId: "a", at: at(NOW - 5 * DAY_MS) }];
		const store = { readEvents: () => events, appendEvents: () => { throw new Error("disk full"); } } as unknown as PracticeReviewStore;
		const chats = { listChats: () => [], getLesson: record } as unknown as ChatStore;
		assert.deepEqual(duePracticeSteps(store, chats, NOW).steps.map((s) => s.lessonChatId), ["due"]);
		assert.equal(error.mock.callCount(), 1);
	});

	it("skips and logs a lesson that cannot be read", () => {
		const error = mock.method(console, "error", () => {});
		const f = fakes((id) => {
			if (id === "due") throw new Error("broken");
			return record(id);
		});
		assert.deepEqual(duePracticeSteps(f.store, f.chats, NOW).steps.map((s) => s.lessonChatId), ["due2"]);
		assert.match(String(error.mock.calls[0]?.arguments[0]), /skipped lesson due:/);
	});
});
