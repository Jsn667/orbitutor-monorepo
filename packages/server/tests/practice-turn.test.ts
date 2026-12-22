/**
 * Slice L1: the end of a turn that moves past a step writes a `completed`
 * event (persistTurn in src/server/turn-service.ts, docs/practice/PLAN.md
 * 4.2). A ledger failure never fails the turn.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { PracticeReviewStore } from "@orbitutor/core/ports";
import type { PracticeEvent } from "@orbitutor/core/practice-ledger";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-practice-turn-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const { chatStore } = await import("#server/store/chats.ts");
const { persistTurn, TurnPersistenceError } = await import("#server/server/turn-service.ts");
const { desktopStores } = await import("#server/server/active-stores.ts");
const { practiceReviewStore } = await import("#server/store/practice-reviews.ts");

const T0 = Date.UTC(2026, 11, 1, 9);
let seq = 0;
const quiz = (nodeId: string, timestamp: number) =>
	({ role: "assistant", timestamp, content: [{ type: "toolCall", id: `c${(seq += 1)}`, name: "quiz", arguments: { nodeId } }] }) as unknown as AgentMessage;

function memoryStore(): PracticeReviewStore & { events: PracticeEvent[] } {
	const events: PracticeEvent[] = [];
	return { events, readEvents: () => [...events], appendEvents: (more) => void events.push(...more) };
}

function captureErrors(): { lines: string[]; restore(): void } {
	const lines: string[] = [];
	const original = console.error;
	console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
	return { lines, restore: () => void (console.error = original) };
}

function lesson(kind?: "practice"): string {
	const record = chatStore.createChat("Lesson", kind);
	chatStore.saveTree(record.id, { nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }], edges: [], version: 1 });
	return record.id;
}

describe("persistTurn and the review ledger", () => {
	it("is wired in the desktop stores", () => {
		assert.equal(desktopStores.practiceReviewStore, practiceReviewStore);
	});

	it("writes a completed event when the turn moves past a step", () => {
		const id = lesson();
		const store = memoryStore();
		persistTurn(chatStore, id, 0, [quiz("a", T0)], false, store);
		assert.deepEqual(store.events, []);
		persistTurn(chatStore, id, 0, [quiz("b", T0 + 5000)], false, store);
		assert.deepEqual(store.events, [{ type: "completed", lessonChatId: id, stepId: "a", at: new Date(T0 + 5000).toISOString() }]);
	});

	it("writes nothing for a practice chat", () => {
		const id = lesson("practice");
		const store = memoryStore();
		persistTurn(chatStore, id, 0, [quiz("a", T0), quiz("b", T0 + 1)], false, store);
		assert.deepEqual(store.events, []);
	});

	it("writes the missing event at the next turn after a failed ledger write (error state: ledger write failure)", () => {
		const id = lesson();
		const store = memoryStore();
		let fail = true;
		const flaky: PracticeReviewStore = {
			readEvents: store.readEvents,
			appendEvents: (more) => {
				if (fail) throw new Error("disk full");
				store.appendEvents(more);
			},
		};
		const original = console.error;
		console.error = () => {};
		try {
			persistTurn(chatStore, id, 0, [quiz("a", T0), quiz("b", T0 + 1000)], false, flaky);
		} finally {
			console.error = original;
		}
		assert.deepEqual(store.events, []);
		fail = false;
		persistTurn(chatStore, id, 2, [quiz("b", T0 + 2000)], false, flaky);
		assert.deepEqual(store.events, [{ type: "completed", lessonChatId: id, stepId: "a", at: new Date(T0 + 1000).toISOString() }]);
	});

	it("does not touch the ledger when the turn save fails", () => {
		const id = lesson();
		const store = memoryStore();
		const failingSave = { ...chatStore, saveMessages: () => assert.fail("disk full") } as typeof chatStore;
		const errors = captureErrors();
		try {
			assert.throws(() => persistTurn(failingSave, id, 0, [quiz("a", T0), quiz("b", T0 + 1)], false, store), TurnPersistenceError);
		} finally {
			errors.restore();
		}
		assert.deepEqual(store.events, []);
		assert.ok(!errors.lines.some((line) => line.includes("[practice]")), errors.lines.join("\n"));
	});

	it("does not touch the ledger for a chat with no plan", () => {
		const id = chatStore.createChat("No plan").id;
		const untouched: PracticeReviewStore = {
			readEvents: () => assert.fail("must not read"),
			appendEvents: () => assert.fail("must not write"),
		};
		const errors = captureErrors();
		let stamped;
		try {
			stamped = persistTurn(chatStore, id, 0, [quiz("a", T0), quiz("b", T0 + 1)], false, untouched);
		} finally {
			errors.restore();
		}
		assert.equal(stamped.length, 2);
		assert.deepEqual(errors.lines, []);
	});

	it("keeps the turn when the ledger write fails, and logs it (error state: ledger write failure)", () => {
		const id = lesson();
		const failing: PracticeReviewStore = {
			readEvents: () => [],
			appendEvents: () => {
				throw new Error("disk full");
			},
		};
		const errors: string[] = [];
		const original = console.error;
		console.error = (...args: unknown[]) => void errors.push(args.map(String).join(" "));
		let stamped;
		try {
			stamped = persistTurn(chatStore, id, 0, [quiz("a", T0), quiz("b", T0 + 1)], false, failing);
		} finally {
			console.error = original;
		}
		assert.equal(stamped.length, 2);
		assert.equal(chatStore.getChat(id)!.messages.length, 2);
		assert.ok(errors.some((line) => line.includes("[practice]") && line.includes(id)));
	});

	it("writes the review of a concluded problem in a practice from steps (slice L2)", () => {
		const record = chatStore.createChat("Practice", "practice", { lessonChatId: "lesson-x", stepIds: ["a"] });
		const store = memoryStore();
		const turn = [
			{ role: "assistant", timestamp: T0, content: [{ type: "toolCall", id: "p1", name: "problem", arguments: { statement: "S", mode: "recall", modelSolution: "M", step: "a" } }] },
			{ role: "toolResult", toolCallId: "p1", toolName: "problem", content: [], isError: false, timestamp: T0 },
			{ role: "assistant", timestamp: T0 + 9, content: [{ type: "toolCall", id: "k1", name: "conclude", arguments: { outcome: "solvedWithHints" } }] },
			{ role: "toolResult", toolCallId: "k1", toolName: "conclude", content: [], isError: false, timestamp: T0 + 9 },
		] as unknown as AgentMessage[];
		persistTurn(chatStore, record.id, 0, turn, false, store);
		assert.deepEqual(store.events, [{ type: "review", lessonChatId: "lesson-x", stepId: "a", practiceChatId: record.id, grade: "hard", at: new Date(T0 + 9).toISOString() }]);
	});

	it("writes no review for a free practice, and a review write failure does not fail the turn (error state)", () => {
		const free = chatStore.createChat("Free", "practice");
		const store = memoryStore();
		const conclude = [
			{ role: "assistant", timestamp: T0, content: [{ type: "toolCall", id: "p2", name: "problem", arguments: { statement: "S", mode: "recall", modelSolution: "M" } }] },
			{ role: "toolResult", toolCallId: "p2", toolName: "problem", content: [], isError: false, timestamp: T0 },
			{ role: "assistant", timestamp: T0, content: [{ type: "toolCall", id: "k2", name: "conclude", arguments: { outcome: "solved" } }] },
			{ role: "toolResult", toolCallId: "k2", toolName: "conclude", content: [], isError: false, timestamp: T0 },
		] as unknown as AgentMessage[];
		persistTurn(chatStore, free.id, 0, conclude, false, store);
		assert.deepEqual(store.events, []);
		const fromSteps = chatStore.createChat("Practice", "practice", { lessonChatId: "lesson-x", stepIds: ["a"] });
		const errors = captureErrors();
		try {
			const broken: PracticeReviewStore = { readEvents: () => { throw new Error("disk gone"); }, appendEvents: () => {} };
			const saved = persistTurn(chatStore, fromSteps.id, 0, conclude, false, broken);
			assert.equal(saved.length, 4);
		} finally {
			errors.restore();
		}
		assert.equal(chatStore.getChat(fromSteps.id)!.messages.length, 4);
		assert.ok(errors.lines.some((line) => line.includes("review events not written")), errors.lines.join("\n"));
	});

	it("writes the missing review at the next turn after a failed write (error state: the ledger cannot be written)", () => {
		const record = chatStore.createChat("Practice", "practice", { lessonChatId: "lesson-x", stepIds: ["a"] });
		const store = memoryStore();
		let fail = true;
		const flaky: PracticeReviewStore = {
			readEvents: store.readEvents,
			appendEvents: (more) => {
				if (fail) throw new Error("disk full");
				store.appendEvents(more);
			},
		};
		const concluded = [
			{ role: "assistant", timestamp: T0, content: [{ type: "toolCall", id: "p3", name: "problem", arguments: { statement: "S", mode: "recall", modelSolution: "M" } }] },
			{ role: "toolResult", toolCallId: "p3", toolName: "problem", content: [], isError: false, timestamp: T0 },
			{ role: "assistant", timestamp: T0 + 5, content: [{ type: "toolCall", id: "k3", name: "conclude", arguments: { outcome: "solved" } }] },
			{ role: "toolResult", toolCallId: "k3", toolName: "conclude", content: [], isError: false, timestamp: T0 + 5 },
		] as unknown as AgentMessage[];
		const errors = captureErrors();
		try {
			persistTurn(chatStore, record.id, 0, concluded, false, flaky);
		} finally {
			errors.restore();
		}
		assert.deepEqual(store.events, []);
		fail = false;
		const later = [{ role: "assistant", timestamp: T0 + 60_000, content: [{ type: "text", text: "Next?" }] }] as unknown as AgentMessage[];
		persistTurn(chatStore, record.id, 0, later, false, flaky);
		persistTurn(chatStore, record.id, 0, later, false, flaky);
		assert.deepEqual(store.events, [{ type: "review", lessonChatId: "lesson-x", stepId: "a", practiceChatId: record.id, grade: "good", at: new Date(T0 + 5).toISOString() }]);
	});
});
