/**
 * Practice from plan steps on the server (slice L2, docs/practice/PLAN.md
 * 4.4 and 4.6): POST /api/chats with `practiceSource` makes the practice
 * session with its context marker and makes no model call; the end of a
 * practice turn writes the `review` events. Each error state of issue L2
 * that the server owns has a test here.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import type { ChatRecord } from "@orbitutor/core/contracts";
import type { LhMessage } from "@orbitutor/core/native-messages";
import type { ChatStore, PracticeReviewStore } from "@orbitutor/core/ports";
import type { PracticeEvent } from "@orbitutor/core/practice-ledger";
import type { PracticeSource } from "@orbitutor/core/practice-source";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-practice-start-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const { POST } = await import("#server/routes/chats.ts");
const { chatStore } = await import("#server/store/chats.ts");
const { writeSettings } = await import("#server/store/settings.ts");
const { configureOwnershipGates } = await import("#server/server/ownership-gates.ts");
const { startStepPractice, PRACTICE_START_FAILED } = await import("#server/server/practice-start.ts");
const { recordOwnPractice } = await import("#server/server/practice.ts");

const T0 = Date.UTC(2026, 11, 1, 9);
const teach = (nodeId: string, text: string, id: string, timestamp = T0) =>
	({ id, role: "assistant", timestamp, content: [{ type: "text", text }, { type: "toolCall", id: `c-${id}`, name: "quiz", arguments: { nodeId } }] }) as unknown as LhMessage;
const learner = (text: string, id: string) => ({ id, role: "user", content: text, timestamp: T0 }) as unknown as LhMessage;

function lesson(title = "Tides"): string {
	const record = chatStore.createChat(title);
	chatStore.saveTree(record.id, { nodes: [{ id: "pull", title: "Uneven pull", summary: "The near side is pulled more." }, { id: "bulges", title: "Two bulges" }, { id: "spring", title: "Spring tides" }], edges: [], version: 1 });
	chatStore.saveMessages(record.id, [teach("pull", "The Moon pulls the near side harder.", "m1"), learner("Because it is closer.", "m2"), teach("bulges", "So there are two bulges.", "m3")]);
	return record.id;
}

const post = (body: unknown) =>
	POST(new Request("http://test/api/chats", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
const configured = () => writeSettings({ version: 1, models: { strong: { model: { provider: "openrouter", id: "m-1" }, thinkingLevel: "low" } } });
const practiceCount = () => chatStore.listChats().filter((c) => c.kind === "practice").length;

afterEach(() => configureOwnershipGates(undefined));

describe("POST /api/chats with practiceSource", () => {
	it("makes the practice session with its source, its model and its context marker, and no turn", async () => {
		configured();
		const lessonId = lesson();
		const res = await post({ practiceSource: { lessonChatId: lessonId, stepIds: ["pull"] } });
		assert.equal(res.status, 200);
		const { id, title } = (await res.json()) as { id: string; title: string };
		assert.equal(title, "Practice: Uneven pull");
		const record = chatStore.getChat(id)!;
		assert.equal(record.kind, "practice");
		assert.deepEqual(record.practiceSource, { lessonChatId: lessonId, stepIds: ["pull"] });
		assert.deepEqual(record.settings, { model: { provider: "openrouter", id: "m-1" }, thinkingLevel: "low" });
		assert.equal(record.messages.length, 1, "only the context marker: the model runs when the learner opens the practice");
		const marker = record.messages[0] as { customType?: string; content?: string };
		assert.equal(marker.customType, "graph-context");
		assert.match(marker.content!, /- \[pull\] "Uneven pull": "The near side is pulled more\."/);
		assert.match(marker.content!, /Tutor: The Moon pulls the near side harder\.\n\nLearner: Because it is closer\./);
		assert.doesNotMatch(marker.content!, /two bulges/);
		assert.equal(record.turns, undefined);
	});

	it("answers 503 with the setup envelope and makes no session without model access (error state)", async () => {
		writeSettings({ version: 1 });
		const lessonId = lesson();
		const before = practiceCount();
		const res = await post({ practiceSource: { lessonChatId: lessonId, stepIds: ["pull"] } });
		assert.equal(res.status, 503);
		const body = (await res.json()) as { code?: string; missing?: string[] };
		assert.equal(body.code, "models_not_configured");
		assert.deepEqual(body.missing, ["strong"]);
		assert.equal(practiceCount(), before);
	});

	it("answers 400 for a source that is not valid and makes no session (error state)", async () => {
		configured();
		const before = practiceCount();
		for (const practiceSource of [null, {}, { lessonChatId: "x", stepIds: [] }, { lessonChatId: "bad id", stepIds: ["a"] }]) {
			const res = await post({ practiceSource });
			assert.equal(res.status, 400, JSON.stringify(practiceSource));
			assert.deepEqual(await res.json(), { error: "The practice steps are not valid." });
		}
		assert.equal(practiceCount(), before);
	});

	it("answers 404 for a lesson that does not exist, or another user's lesson (error state)", async () => {
		configured();
		const missing = await post({ practiceSource: { lessonChatId: "chat_missing", stepIds: ["a"] } });
		assert.equal(missing.status, 404);
		assert.deepEqual(await missing.json(), { error: "The lesson does not exist." });
		const lessonId = lesson();
		writeSettings({ version: 1 }); // The owner check comes before the model check.
		configureOwnershipGates({ foreignChat: (_id, body) => Response.json(body, { status: 404 }), foreignFolder: () => undefined, activityTargetOwned: () => true });
		const foreign = await post({ practiceSource: { lessonChatId: lessonId, stepIds: ["pull"] } });
		assert.equal(foreign.status, 404);
		assert.deepEqual(await foreign.json(), { error: "The lesson does not exist." });
	});

	it("answers 409 for a step that is no longer in the plan and makes no session (error state)", async () => {
		configured();
		const lessonId = lesson();
		const before = practiceCount();
		const res = await post({ practiceSource: { lessonChatId: lessonId, stepIds: ["pull", "gone"] } });
		assert.equal(res.status, 409);
		assert.deepEqual(await res.json(), { error: "A step is no longer in the lesson plan. Open the plan again." });
		assert.equal(practiceCount(), before);
	});

	it("keeps the problem limit of a warm-up on the record and in the context (slice L5)", async () => {
		configured();
		const lessonId = lesson();
		const res = await post({ practiceSource: { lessonChatId: lessonId, stepIds: ["pull"], maxProblems: 3 } });
		assert.equal(res.status, 200);
		const record = chatStore.getChat(((await res.json()) as { id: string }).id)!;
		assert.deepEqual(record.practiceSource, { lessonChatId: lessonId, stepIds: ["pull"], maxProblems: 3 });
		assert.match(String((record.messages[0] as { content?: unknown }).content), /at most 3 problems/);
	});

	it("answers 400 for a problem limit that is not a whole number from 1 to 10, and makes no session (slice L5, error state)", async () => {
		configured();
		const lessonId = lesson();
		const before = practiceCount();
		for (const maxProblems of [0, 11, 2.5, "3", null]) {
			const res = await post({ practiceSource: { lessonChatId: lessonId, stepIds: ["pull"], maxProblems } });
			assert.equal(res.status, 400, JSON.stringify(maxProblems));
			assert.deepEqual(await res.json(), { error: "The practice steps are not valid." });
		}
		assert.equal(practiceCount(), before);
	});

	it("makes no session for a missing lesson, and answers 409 for a lesson with no plan (error state)", async () => {
		configured();
		const noPlan = chatStore.createChat("No plan yet");
		const before = practiceCount();
		assert.equal((await post({ practiceSource: { lessonChatId: "chat_missing", stepIds: ["a"] } })).status, 404);
		const res = await post({ practiceSource: { lessonChatId: noPlan.id, stepIds: ["a"] } });
		assert.equal(res.status, 409);
		assert.deepEqual(await res.json(), { error: "A step is no longer in the lesson plan. Open the plan again." });
		assert.equal(practiceCount(), before);
	});

	it("does not practice a practice session", async () => {
		configured();
		const practice = chatStore.createChat("Practice", "practice");
		const res = await post({ practiceSource: { lessonChatId: practice.id, stepIds: ["a"] } });
		assert.equal(res.status, 404);
	});

	it("keeps the free practice and teach paths as they were", async () => {
		configured();
		const res = await post({ title: "solve recurrences", kind: "practice" });
		assert.equal(res.status, 200);
		const record = chatStore.getChat(((await res.json()) as { id: string }).id)!;
		assert.equal(record.practiceSource, undefined);
		assert.deepEqual(record.messages, []);
	});
});

describe("startStepPractice", () => {
	const graphStore = (nodes: unknown[] = [], chains: unknown[] = []) => ({ readNodes: () => nodes as never, readChains: () => chains as never });

	it("names the lesson and the count for more steps, and adds the steps' propositions", () => {
		const lessonId = lesson("Ocean tides");
		const nodes = [
			{ id: "n_1", name: "Near pull", statement: "The near side is pulled more.", provenance: [{ chatId: lessonId, messageId: "m2" }], createdAt: "" },
			{ id: "n_2", name: "Elsewhere", statement: "Other.", provenance: [{ chatId: "other", messageId: "m2" }], createdAt: "" },
		];
		const result = startStepPractice({ chatStore, graphStore: graphStore(nodes), strong: undefined }, { lessonChatId: lessonId, stepIds: ["pull", "bulges"] });
		assert.equal(result.status, 200);
		const { id, title } = result.body as { id: string; title: string };
		assert.equal(title, "Practice: Ocean tides (2 steps)");
		const record = chatStore.getChat(id)!;
		assert.equal(record.settings, undefined);
		const content = (record.messages[0] as { content: string }).content;
		assert.match(content, /- \[n_1\] "Near pull": "The near side is pulled more\."/);
		assert.doesNotMatch(content, /n_2/);
		assert.match(content, /<lesson-excerpt step="bulges">\nTutor: So there are two bulges\./);
	});

	it("gives a step with no tagged call no excerpt", () => {
		const lessonId = lesson();
		const result = startStepPractice({ chatStore, graphStore: graphStore(), strong: undefined }, { lessonChatId: lessonId, stepIds: ["spring"] });
		const content = (chatStore.getChat((result.body as { id: string }).id)!.messages[0] as { content: string }).content;
		assert.match(content, /- \[spring\] "Spring tides"/);
		assert.doesNotMatch(content, /lesson-excerpt/);
	});

	it("answers 500 and leaves no session when the start fails after the session is made (error state)", () => {
		const lessonId = lesson();
		const before = practiceCount();
		const failing: ChatStore = { ...chatStore, saveMessages: () => { throw new Error("disk full"); } };
		const original = console.error;
		console.error = () => {};
		try {
			const result = startStepPractice({ chatStore: failing, graphStore: graphStore(), strong: undefined }, { lessonChatId: lessonId, stepIds: ["pull"] });
			assert.equal(result.status, 500);
			assert.deepEqual(result.body, { error: PRACTICE_START_FAILED });
			assert.equal(PRACTICE_START_FAILED, "The practice could not start. Try again.");
		} finally {
			console.error = original;
		}
		assert.equal(practiceCount(), before);
	});

	it("adds the reasoning chains among the steps' propositions, by name", () => {
		const lessonId = lesson();
		const node = (id: string, name: string, messageId: string) => ({ id, name, statement: `${name}.`, provenance: [{ chatId: lessonId, messageId }], createdAt: "" });
		const chain = { id: "ch_1", premises: ["n_1"], conclusion: "n_2", provenance: [{ chatId: lessonId, messageId: "m1" }] };
		const nodes = [node("n_1", "Near pull", "m1"), node("n_2", "Bulge", "m3")];
		const marker = (stepIds: string[]) => {
			const result = startStepPractice({ chatStore, graphStore: graphStore(nodes, [chain]), strong: undefined }, { lessonChatId: lessonId, stepIds });
			return (chatStore.getChat((result.body as { id: string }).id)!.messages[0] as { content: string }).content;
		};
		const lines = marker(["pull", "bulges"]).split("Reasoning chains among them")[1] ?? "";
		assert.match(lines, /Near pull/);
		assert.match(lines, /Bulge/);
		// A chain needs both ends in the session. Alone, a proposition shows with no premises (chainsForSelection).
		assert.equal(marker(["pull"]).split("Reasoning chains among them (premises → conclusion):\n")[1], '- "Near pull (no premises)"');
	});

	it("answers 500 when the half-made session cannot be deleted either (error state)", () => {
		const lessonId = lesson();
		const fail = () => { throw new Error("disk full"); };
		const original = console.error;
		console.error = () => {};
		try {
			const result = startStepPractice({ chatStore: { ...chatStore, saveMessages: fail, deleteChat: fail }, graphStore: graphStore(), strong: undefined }, { lessonChatId: lessonId, stepIds: ["pull"] });
			assert.equal(result.status, 500);
			assert.deepEqual(result.body, { error: "The practice could not start. Try again." });
		} finally {
			console.error = original;
		}
	});

	it("answers 500 and makes no session when the graph cannot be read (error state)", () => {
		const lessonId = lesson();
		const before = practiceCount();
		const original = console.error;
		console.error = () => {};
		try {
			const broken = { readNodes: () => { throw new Error("bad graph"); }, readChains: () => [] as never };
			const result = startStepPractice({ chatStore, graphStore: broken, strong: undefined }, { lessonChatId: lessonId, stepIds: ["pull"] });
			assert.equal(result.status, 500);
		} finally {
			console.error = original;
		}
		assert.equal(practiceCount(), before);
	});
});

describe("recordOwnPractice (end of a turn in a practice session)", () => {
	const recordPracticeReviews = (store: PracticeReviewStore, id: string, practiceSource: PracticeSource, messages: LhMessage[]) =>
		recordOwnPractice(store, chatStore, { id, kind: "practice", practiceSource, messages } as ChatRecord);
	const memoryStore = (events: PracticeEvent[] = []): PracticeReviewStore & { events: PracticeEvent[] } => ({
		events,
		readEvents() { return [...this.events]; },
		appendEvents(added) { this.events.push(...added); },
	});
	let k = 0;
	const solve = (step: string, outcome: string, at: number): LhMessage[] => {
		const p = `p${++k}`;
		const c = `k${k}`;
		return [
			{ id: `a${k}`, role: "assistant", timestamp: at, content: [{ type: "toolCall", id: p, name: "problem", arguments: { statement: "S", mode: "recall", modelSolution: "M", step } }] },
			{ id: `r${k}`, role: "toolResult", toolCallId: p, toolName: "problem", content: [], isError: false, timestamp: at },
			{ id: `b${k}`, role: "assistant", timestamp: at + 1, content: [{ type: "toolCall", id: c, name: "conclude", arguments: { outcome } }] },
			{ id: `s${k}`, role: "toolResult", toolCallId: c, toolName: "conclude", content: [], isError: false, timestamp: at + 1 },
		] as unknown as LhMessage[];
	};
	const source = { lessonChatId: "L", stepIds: ["a", "b"] };

	it("writes one review for each graded step", () => {
		const store = memoryStore();
		assert.equal(recordPracticeReviews(store, "P", source, [...solve("a", "solved", T0), ...solve("b", "dismissed", T0 + 10)]), 1);
		assert.deepEqual(store.events, [{ type: "review", lessonChatId: "L", stepId: "a", practiceChatId: "P", grade: "good", at: new Date(T0 + 1).toISOString() }]);
	});

	it("is idempotent, and writes a new line only when the grade goes down", () => {
		const store = memoryStore();
		const first = solve("a", "solvedWithHints", T0);
		recordPracticeReviews(store, "P", source, first);
		assert.equal(recordPracticeReviews(store, "P", source, first), 0);
		const better = [...first, ...solve("a", "solved", T0 + 10)];
		assert.equal(recordPracticeReviews(store, "P", source, better), 0);
		const worse = [...better, ...solve("a", "movedOn", T0 + 20)];
		assert.equal(recordPracticeReviews(store, "P", source, worse), 1);
		assert.deepEqual(store.events.map((e) => (e as { grade: string }).grade), ["hard", "again"]);
		assert.equal(recordPracticeReviews(store, "P", source, worse), 0);
	});

	it("does not read lines of other sessions as its own", () => {
		const store = memoryStore([{ type: "review", lessonChatId: "L", stepId: "a", practiceChatId: "OTHER", grade: "again", at: new Date(T0).toISOString() }]);
		assert.equal(recordPracticeReviews(store, "P", source, solve("a", "solved", T0)), 1);
	});

	it("does not read a line of another step as its own", () => {
		const store = memoryStore([{ type: "review", lessonChatId: "L", stepId: "b", practiceChatId: "P", grade: "again", at: new Date(T0).toISOString() }]);
		assert.equal(recordPracticeReviews(store, "P", source, solve("a", "solved", T0)), 1);
	});

	it("compares with the lowest line of the session, in any line order", () => {
		const line = (grade: "again" | "good"): PracticeEvent => ({ type: "review", lessonChatId: "L", stepId: "a", practiceChatId: "P", grade, at: new Date(T0).toISOString() });
		for (const events of [[line("again"), line("good")], [line("good"), line("again")]]) {
			assert.equal(recordPracticeReviews(memoryStore(events), "P", source, solve("a", "solvedWithHints", T0)), 0);
		}
	});

	it("reads nothing when the session has no grade", () => {
		const store = memoryStore();
		let reads = 0;
		const counted = { ...store, readEvents: () => { reads += 1; return []; } };
		assert.equal(recordPracticeReviews(counted, "P", source, []), 0);
		assert.equal(reads, 0);
	});
});
