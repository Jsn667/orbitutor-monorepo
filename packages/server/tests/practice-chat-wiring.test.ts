/**
 * Slice L1, end to end on the desktop: a real teach turn through
 * handleChatRequest (a scripted faux model) that moves past a plan step
 * writes the `completed` event to the desktop ledger file, and the route
 * then shows the "New" ring on that step. This pins the wiring from
 * chat-handler.ts to persistTurn and the active practice store.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { buildAnswer, normalizeOptions, resolveCorrect, type QuestionData } from "@orbitutor/core/question-core";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-practice-wiring-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const { createTeacherAgent } = await import("#server/agent/teacher-agent.ts");
const { handleChatRequest } = await import("#server/server/chat-handler.ts");
const { runningTurn } = await import("#server/server/turn-runs.ts");
const { chatStore } = await import("#server/store/chats.ts");
const { practiceReviewStore } = await import("#server/store/practice-reviews.ts");
const { GET } = await import("#server/routes/practice/steps.ts");

const quizOn = (nodeId: string) => ({
	question: `A question on ${nodeId}?`,
	options: [{ label: "Yes" }, { label: "No" }],
	correctAnswer: "Yes",
	explanation: "Because.",
	type: "check",
	nodeId,
});

type Factory = Parameters<typeof handleChatRequest>[1];

async function runTurn(chatId: string, input: unknown, factory: Factory): Promise<void> {
	const req = new Request("http://test/api/chat", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ chatId, input }),
	});
	const ack = await handleChatRequest(req, factory);
	assert.equal(ack.status, 200, await ack.clone().text());
	const handle = runningTurn(chatId);
	if (handle) await new Response(handle.subscribe()).text();
}

function answerFor(input: ReturnType<typeof quizOn>, callId: string) {
	const options = normalizeOptions(input.options);
	const qd: QuestionData = {
		id: callId,
		kind: "quiz",
		question: input.question,
		mode: "single-select",
		options,
		correctIndices: resolveCorrect(input.correctAnswer, options).indices,
		explanation: input.explanation,
		createdAt: new Date().toISOString(),
	};
	return buildAnswer(qd, { values: ["Yes"] });
}

describe("a teach turn and the review ledger (desktop wiring)", () => {
	it("writes the completed event when a real turn moves past a step, and the route shows the New ring", async () => {
		const chat = chatStore.createChat("Lesson");
		chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		chatStore.saveTree(chat.id, { nodes: [{ id: "first", title: "First" }, { id: "second", title: "Second" }], edges: [], version: 1 });
		const faux = createFauxCore({});
		faux.setResponses([
			() => fauxAssistantMessage([fauxToolCall("quiz", quizOn("first"), { id: "call-1" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxToolCall("quiz", quizOn("second"), { id: "call-2" })], { stopReason: "toolUse" }),
		]);
		const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
		const factory: Factory = (opts) => createTeacherAgent(undefined, { engine, messages: opts.messages });

		await runTurn(chat.id, { type: "text", text: "teach me" }, factory);
		assert.deepEqual(practiceReviewStore.readEvents(), [], "the current step is not complete yet");

		await runTurn(chat.id, { type: "answer", toolCallId: "call-1", answer: answerFor(quizOn("first"), "call-1") }, factory);
		const events = practiceReviewStore.readEvents();
		assert.deepEqual(
			events.map((e) => (e.type === "completed" ? `${e.lessonChatId}/${e.stepId}` : e.type)),
			[`${chat.id}/first`],
		);

		const res = await GET(new Request(`http://localhost/api/practice/steps?lesson=${chat.id}`));
		assert.equal(res.status, 200);
		const body = (await res.json()) as { steps: { stepId: string; level: string }[] };
		assert.deepEqual(body.steps.map((s) => [s.stepId, s.level]), [["first", "new"]]);
	});
});
