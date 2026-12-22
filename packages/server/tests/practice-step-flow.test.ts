/**
 * Slice L2, end to end on the desktop: POST /api/chats with `practiceSource`,
 * then real practice turns through handleChatRequest (a scripted faux model).
 * The model sees the step's lesson text, a pose with a foreign step is
 * refused, and the concluded problem changes the ring and the due date that
 * GET /api/practice/steps gives ("Done when" of issue L2).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type AssistantMessage, type TranscriptContext } from "@earendil-works/pi-ai";
import type { LhMessage } from "@orbitutor/core/native-messages";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-practice-step-flow-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const { createPracticeAgent } = await import("#server/agent/teacher-agent.ts");
const { handleChatRequest } = await import("#server/server/chat-handler.ts");
const { runningTurn } = await import("#server/server/turn-runs.ts");
const { chatStore } = await import("#server/store/chats.ts");
const { writeSettings } = await import("#server/store/settings.ts");
const { practiceReviewStore } = await import("#server/store/practice-reviews.ts");
const { POST } = await import("#server/routes/chats.ts");
const { GET } = await import("#server/routes/practice/steps.ts");
const dismissRoute = await import("#server/routes/chats/[id]/dismiss.ts");

const DAY = 86_400_000;
type Factory = Parameters<typeof handleChatRequest>[1];
type Shown = { stepId: string; level: string; dueAt: string; sessions: number };

function lesson(): string {
	const record = chatStore.createChat("Tides");
	chatStore.saveTree(record.id, { nodes: [{ id: "pull", title: "Uneven pull" }, { id: "bulges", title: "Two bulges" }], edges: [], version: 1 });
	const teach = (id: string, nodeId: string, text: string) => ({ id, role: "assistant", timestamp: 1, content: [{ type: "text", text }, { type: "toolCall", id: `c-${id}`, name: "quiz", arguments: { nodeId } }] });
	chatStore.saveMessages(record.id, [teach("m1", "pull", "The near side feels a stronger pull."), teach("m2", "bulges", "The far side has a bulge too.")] as unknown as LhMessage[]);
	// The step was complete two days ago, so its first practice is overdue.
	practiceReviewStore.appendEvents([{ type: "completed", lessonChatId: record.id, stepId: "pull", at: new Date(Date.now() - 2 * DAY).toISOString() }]);
	return record.id;
}

async function start(lessonChatId: string, stepIds: string[]): Promise<string> {
	writeSettings({ version: 1, models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } } } });
	const res = await POST(new Request("http://test/api/chats", { method: "POST", body: JSON.stringify({ practiceSource: { lessonChatId, stepIds } }) }));
	assert.equal(res.status, 200, await res.clone().text());
	return ((await res.json()) as { id: string }).id;
}

/** A practice agent that answers with `replies`; `seen` keeps each prompt. */
function scripted(chatId: string, replies: AssistantMessage[]): { factory: Factory; seen: string[] } {
	const seen: string[] = [];
	const faux = createFauxCore({});
	faux.setResponses(replies.map((reply) => (context: TranscriptContext) => {
		seen.push(JSON.stringify(context.messages));
		return reply;
	}));
	const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
	return { seen, factory: (opts) => createPracticeAgent({ chatId, chatStore }, { engine, messages: opts.messages }) };
}

async function turn(chatId: string, input: unknown, factory: Factory): Promise<void> {
	const ack = await handleChatRequest(new Request("http://test/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId, input }) }), factory);
	assert.equal(ack.status, 200, await ack.clone().text());
	const handle = runningTurn(chatId);
	if (handle) await new Response(handle.subscribe()).text();
}

async function steps(lessonChatId: string): Promise<Shown[]> {
	const res = await GET(new Request(`http://localhost/api/practice/steps?lesson=${lessonChatId}`));
	assert.equal(res.status, 200);
	return ((await res.json()) as { steps: Shown[] }).steps;
}

const pose = (id: string, step?: string) =>
	fauxAssistantMessage([fauxToolCall("problem", { statement: "Which side feels more pull?", mode: "recall", modelSolution: "The near side.", ...(step ? { step } : {}) }, { id })], { stopReason: "toolUse" });
const conclude = (id: string, outcome: string) =>
	fauxAssistantMessage([fauxToolCall("conclude", { outcome, verdict: "Done.", rung: null, missClass: null, retest: false }, { id })], { stopReason: "toolUse" });
const say = (text: string) => fauxAssistantMessage([fauxText(text)]);

describe("a practice from a plan step (desktop wiring)", () => {
	it("asks about the step, refuses a foreign step, and its result changes the ring and the due date", async () => {
		const lessonId = lesson();
		const [before] = await steps(lessonId);
		assert.deepEqual([before!.stepId, before!.level, before!.sessions], ["pull", "new", 0]);
		assert.ok(Date.parse(before!.dueAt) < Date.now(), "the step is overdue before the practice");

		const chatId = await start(lessonId, ["pull"]);
		const { factory, seen } = scripted(chatId, [pose("p-bad", "bulges"), pose("p-1", "pull"), conclude("k-1", "solvedWithHints"), say("Good work.")]);
		await turn(chatId, { type: "text", text: "Practice with me." }, factory);
		assert.ok(seen[0]!.includes("The near side feels a stronger pull."), "the model reads the step's lesson text");
		assert.ok(!seen[0]!.includes("The far side has a bulge too."), "the model does not read the other step's text");
		assert.ok(seen[1]!.includes("is not a step of this session"), "the refusal goes back to the model");
		assert.equal((await steps(lessonId))[0]!.sessions, 0, "an open problem is no review");

		await turn(chatId, { type: "thinking", problemCallId: "p-1", text: "The near side." }, factory);
		const reviews = practiceReviewStore.readEvents().filter((e) => e.type === "review");
		assert.deepEqual(reviews.map((e) => [e.lessonChatId, e.stepId, e.practiceChatId, e.grade]), [[lessonId, "pull", chatId, "hard"]]);
		const shown = await steps(lessonId);
		assert.equal(shown.length, 1);
		assert.equal(shown[0]!.sessions, 1);
		assert.notEqual(shown[0]!.level, "new");
		assert.ok(Date.parse(shown[0]!.dueAt) > Date.now(), "the next practice is in the future");
	});

	it("writes no review for a dismissed problem, and the ring stays (error state)", async () => {
		const lessonId = lesson();
		const before = await steps(lessonId);
		const chatId = await start(lessonId, ["pull"]);
		const { factory } = scripted(chatId, [pose("p-2"), say("Something else, then.")]);
		await turn(chatId, { type: "text", text: "Practice with me." }, factory);
		const dismissed = await dismissRoute.POST(
			new Request(`http://test/api/chats/${chatId}/dismiss`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input: { type: "dismiss-problem", problemCallId: "p-2" } }) }),
			{ params: Promise.resolve({ id: chatId }) },
		);
		assert.equal(dismissed.status, 200);
		await turn(chatId, { type: "text", text: "Another one." }, factory);
		assert.ok(JSON.stringify(chatStore.getChat(chatId)!.messages).includes('"dismissed"'), "the dismissal is in the record");
		assert.deepEqual(practiceReviewStore.readEvents().filter((e) => e.type === "review" && e.practiceChatId === chatId), []);
		assert.deepEqual(await steps(lessonId), before);
	});
});
