/**
 * The review ledger on the desktop (src/store/practice-reviews.ts) and the
 * practice service (src/server/practice.ts): the completions at the end of a
 * turn, the one-time backfill and the steps of one lesson. Error states from
 * docs/practice/PLAN.md 6 and issue L1.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { LhMessage } from "@orbitutor/core/native-messages";
import type { ChatStore, PracticeReviewStore } from "@orbitutor/core/ports";
import type { ChatRecord, PlanTree } from "@orbitutor/core/contracts";
import { DAY_MS, serializePracticeEvent, type PracticeEvent } from "@orbitutor/core/practice-ledger";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-practice-store-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const { practiceReviewStore, PRACTICE_LEDGER_FILE } = await import("#server/store/practice-reviews.ts");
const { chatStore } = await import("#server/store/chats.ts");
const { ensurePracticeBackfill, lessonPracticeSteps, recordOwnPractice } = await import("#server/server/practice.ts");

const T0 = Date.UTC(2026, 11, 1, 9);
const iso = (ms: number) => new Date(ms).toISOString();
const plan = (ids: string[]): PlanTree => ({ nodes: ids.map((id) => ({ id, title: id })), edges: [], version: 1 });
let seq = 0;
const quizAt = (nodeId: string, timestamp: number): LhMessage =>
	({ id: `m${(seq += 1)}`, role: "assistant", timestamp, content: [{ type: "toolCall", id: `c${seq}`, name: "quiz", arguments: { nodeId } }] }) as unknown as LhMessage;

function captureWarnings(): { lines: string[]; restore(): void } {
	const lines: string[] = [];
	const original = console.warn;
	console.warn = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
	return { lines, restore: () => void (console.warn = original) };
}

function resetLedger(): void {
	fs.rmSync(path.join(process.env.LH_DATA_DIR!, "practice"), { recursive: true, force: true });
}

/** A lesson with a plan and quiz calls on `steps`, in order. */
function lesson(steps: string[], ids = ["a", "b", "c"]): string {
	const record = chatStore.createChat("Lesson");
	chatStore.saveTree(record.id, plan(ids));
	chatStore.saveMessages(record.id, steps.map((s, i) => quizAt(s, T0 + i * 1000)));
	return record.id;
}

describe("the desktop ledger file", () => {
	beforeEach(resetLedger);

	it("lives at <dataDir>/practice/reviews.jsonl", () => {
		assert.equal(PRACTICE_LEDGER_FILE, path.join(process.env.LH_DATA_DIR!, "practice", "reviews.jsonl"));
	});

	it("reads a missing file as no events (error state: missing ledger)", () => {
		assert.deepEqual(practiceReviewStore.readEvents(), []);
	});

	it("reads an empty file as no events (error state: empty ledger)", () => {
		fs.mkdirSync(path.dirname(PRACTICE_LEDGER_FILE), { recursive: true });
		fs.writeFileSync(PRACTICE_LEDGER_FILE, "");
		assert.deepEqual(practiceReviewStore.readEvents(), []);
	});

	it("appends lines and reads them back in order", () => {
		const a: PracticeEvent = { type: "completed", lessonChatId: "l", stepId: "a", at: iso(T0) };
		const b: PracticeEvent = { type: "completed", lessonChatId: "l", stepId: "b", at: iso(T0) };
		practiceReviewStore.appendEvents([a]);
		practiceReviewStore.appendEvents([b]);
		practiceReviewStore.appendEvents([]);
		assert.deepEqual(practiceReviewStore.readEvents(), [a, b]);
		assert.equal(fs.readFileSync(PRACTICE_LEDGER_FILE, "utf8"), `${serializePracticeEvent(a)}\n${serializePracticeEvent(b)}\n`);
	});

	it("creates the ledger file readable by the owner only", { skip: process.platform === "win32" }, () => {
		practiceReviewStore.appendEvents([{ type: "completed", lessonChatId: "l", stepId: "a", at: iso(T0) }]);
		assert.equal(fs.statSync(PRACTICE_LEDGER_FILE).mode & 0o777, 0o600);
	});

	it("skips and logs a broken line, and keeps the good lines (error state: broken line)", () => {
		const a: PracticeEvent = { type: "completed", lessonChatId: "l", stepId: "a", at: iso(T0) };
		fs.mkdirSync(path.dirname(PRACTICE_LEDGER_FILE), { recursive: true });
		fs.writeFileSync(PRACTICE_LEDGER_FILE, `{broken\n${serializePracticeEvent(a)}\n`);
		const warn = captureWarnings();
		try {
			assert.deepEqual(practiceReviewStore.readEvents(), [a]);
		} finally {
			warn.restore();
		}
		assert.equal(warn.lines.length, 1);
		assert.match(warn.lines[0]!, /skipped 1 broken line/);
	});

	it("starts a new line after a cut last line", () => {
		const a: PracticeEvent = { type: "completed", lessonChatId: "l", stepId: "a", at: iso(T0) };
		fs.mkdirSync(path.dirname(PRACTICE_LEDGER_FILE), { recursive: true });
		fs.writeFileSync(PRACTICE_LEDGER_FILE, `{"type":"compl`);
		practiceReviewStore.appendEvents([a]);
		const warn = captureWarnings();
		try {
			assert.deepEqual(practiceReviewStore.readEvents(), [a]);
		} finally {
			warn.restore();
		}
	});

	it("throws when the ledger cannot be read at all (error state: read failure)", () => {
		fs.mkdirSync(PRACTICE_LEDGER_FILE, { recursive: true }); // a folder, not a file
		assert.throws(() => practiceReviewStore.readEvents());
	});
});

/** The end of a turn in a lesson. */
const recordStepCompletions = (store: PracticeReviewStore, id: string, tree: ReturnType<typeof plan>, messages: LhMessage[], now?: number) =>
	recordOwnPractice(store, chatStore, { id, tree, messages } as ChatRecord, now);

describe("recordOwnPractice (end of a turn in a lesson)", () => {
	beforeEach(resetLedger);

	it("writes one completed event for each step the lesson moved past", () => {
		const n = recordStepCompletions(practiceReviewStore, "lesson-x", plan(["a", "b", "c"]), [quizAt("a", T0), quizAt("b", T0 + 5000)]);
		assert.equal(n, 1);
		assert.deepEqual(practiceReviewStore.readEvents(), [{ type: "completed", lessonChatId: "lesson-x", stepId: "a", at: iso(T0 + 5000) }]);
	});

	it("is idempotent: a second turn writes only the new completions", () => {
		const messages = [quizAt("a", T0), quizAt("b", T0 + 5000)];
		recordStepCompletions(practiceReviewStore, "lesson-x", plan(["a", "b", "c"]), messages);
		const n = recordStepCompletions(practiceReviewStore, "lesson-x", plan(["a", "b", "c"]), [...messages, quizAt("c", T0 + 9000)]);
		assert.equal(n, 1);
		assert.deepEqual(
			practiceReviewStore.readEvents().map((e) => (e.type === "completed" ? e.stepId : e.type)),
			["a", "b"],
		);
	});

	it("uses now when the message has no time", () => {
		const noTime = { ...quizAt("b", 0), timestamp: undefined } as unknown as LhMessage;
		recordStepCompletions(practiceReviewStore, "lesson-x", plan(["a", "b"]), [quizAt("a", T0), noTime], T0 + 7);
		assert.deepEqual(practiceReviewStore.readEvents(), [{ type: "completed", lessonChatId: "lesson-x", stepId: "a", at: iso(T0 + 7) }]);
	});

	it("writes nothing for a lesson with no completed step, and does not read the ledger", () => {
		const store: PracticeReviewStore = {
			readEvents: () => assert.fail("must not read"),
			appendEvents: () => assert.fail("must not write"),
		};
		assert.equal(recordStepCompletions(store, "lesson-x", plan(["a"]), [quizAt("a", T0)]), 0);
	});
});

describe("ensurePracticeBackfill (old lessons)", () => {
	beforeEach(resetLedger);

	it("writes the completions of every old lesson once, then the marker", () => {
		const first = lesson(["a", "b"]);
		const second = lesson(["a", "b", "c"]);
		const practice = chatStore.createChat("Practice", "practice");
		const n = ensurePracticeBackfill(practiceReviewStore, chatStore, T0 + DAY_MS);
		assert.ok(n >= 3, String(n));
		const events = practiceReviewStore.readEvents();
		const keys = events.filter((e) => e.type === "completed").map((e) => `${e.lessonChatId}/${e.stepId}`);
		assert.ok(keys.includes(`${first}/a`));
		assert.ok(keys.includes(`${second}/a`) && keys.includes(`${second}/b`));
		assert.ok(!keys.some((k) => k.startsWith(`${practice.id}/`)));
		assert.deepEqual(events.at(-1), { type: "backfill", version: 1, at: iso(T0 + DAY_MS) });
		// Once only.
		assert.equal(ensurePracticeBackfill(practiceReviewStore, chatStore, T0 + 2 * DAY_MS), 0);
		assert.equal(practiceReviewStore.readEvents().length, events.length);
	});

	it("does not write a completion twice when the live path wrote it first", () => {
		const id = lesson(["a", "b"]);
		recordStepCompletions(practiceReviewStore, id, plan(["a", "b", "c"]), chatStore.getChat(id)!.messages);
		ensurePracticeBackfill(practiceReviewStore, chatStore, T0);
		const forLesson = practiceReviewStore.readEvents().filter((e) => e.type === "completed" && e.lessonChatId === id);
		assert.equal(forLesson.length, 1);
	});

	it("skips a lesson that cannot be read, logs it, and still finishes (error state: backfill failure)", () => {
		const good = lesson(["a", "b"]);
		const broken: ChatStore = {
			...chatStore,
			listChats: () => [...chatStore.listChats(), { ...chatStore.listChats()[0]!, id: "chat_broken" }],
			getChat: (id: string) => {
				if (id === "chat_broken") throw new Error("bad file");
				return chatStore.getChat(id);
			},
		};
		const errors: string[] = [];
		const original = console.error;
		console.error = (...args: unknown[]) => void errors.push(args.map(String).join(" "));
		try {
			ensurePracticeBackfill(practiceReviewStore, broken, T0);
		} finally {
			console.error = original;
		}
		assert.ok(errors.some((line) => line.includes("chat_broken")));
		const events = practiceReviewStore.readEvents();
		assert.ok(events.some((e) => e.type === "completed" && e.lessonChatId === good));
		assert.equal(events.at(-1)?.type, "backfill");
	});
});

describe("lessonPracticeSteps (the route body)", () => {
	beforeEach(resetLedger);

	it("gives the New ring, due one day after completion, after the backfill", () => {
		const id = lesson(["a", "b"]);
		const body = lessonPracticeSteps(practiceReviewStore, chatStore, id, T0 + 60_000);
		assert.deepEqual(body, {
			lessonChatId: id,
			steps: [{ stepId: "a", level: "new", completedAt: iso(T0 + 1000), dueAt: iso(T0 + 1000 + DAY_MS), sessions: 0 }],
		});
	});

	it("answers null for a lesson that does not exist (error state: deleted lesson)", () => {
		assert.equal(lessonPracticeSteps(practiceReviewStore, chatStore, "chat_missing", T0), null);
	});

	it("keeps the ledger lines of a deleted lesson", () => {
		const id = lesson(["a", "b"]);
		lessonPracticeSteps(practiceReviewStore, chatStore, id, T0);
		chatStore.deleteChat(id);
		assert.equal(lessonPracticeSteps(practiceReviewStore, chatStore, id, T0), null);
		assert.ok(practiceReviewStore.readEvents().some((e) => e.type === "completed" && e.lessonChatId === id));
	});

	it("still answers from the ledger when the backfill cannot be written, and logs it (error state: backfill write failure)", () => {
		const id = lesson(["a", "b"]);
		const held: PracticeEvent[] = [{ type: "completed", lessonChatId: id, stepId: "a", at: iso(T0) }];
		const readOnly = { readEvents: () => held.map((e) => ({ ...e })), appendEvents: () => { throw new Error("EACCES"); } };
		const lines: string[] = [];
		const original = console.error;
		console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
		try {
			const body = lessonPracticeSteps(readOnly, chatStore, id, T0 + 60_000);
			assert.deepEqual(body?.steps.map((s) => s.stepId), ["a"]);
		} finally {
			console.error = original;
		}
		assert.equal(lines.length, 1);
		assert.match(lines[0]!, /^\[practice\] backfill not written: Error: EACCES/);
	});

	it("gives no steps for a lesson with no plan", () => {
		const record = chatStore.createChat("No plan");
		assert.deepEqual(lessonPracticeSteps(practiceReviewStore, chatStore, record.id, T0)?.steps, []);
	});
});
