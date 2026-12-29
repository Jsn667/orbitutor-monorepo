/** No import from a phone starts a turn on the screen of a lesson, and the learner can still continue (ADR 0005, S4). */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import type { ChatInput } from "@orbitutor/core/input-events";
import { measuredContextTokens } from "@orbitutor/core/context-usage";
import { subscribe } from "@orbitutor/core/events";
import { cliContextWindowOf, needsContinuation, toLlmMessages, type LhMessage } from "@orbitutor/core/native-messages";
import { SessionModel } from "@orbitutor/core/session-core";
import { newFamily, type SyncVersion } from "@orbitutor/core/sync/index";
import { call, idsOf, reply, result, thread, user, version } from "./helpers/sync-records.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-turns-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.OPENROUTER_API_KEY = "test-only";
const { body, familyOf, L, P, post, wipe } = await import("./helpers/sync-service.ts");
const { GET: getChatRoute } = await import("../src/routes/chats/[id].ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { stores } = await import("../src/server/stores.ts");
const { rememberTurnFailure, turnFailure } = await import("../src/server/turn-runs.ts");
const { endWork } = await import("../src/server/sync/run-work.ts");
const { chatStore, syncStore } = stores;

beforeEach(() => wipe(root));
after(() => {
	endWork();
	fs.rmSync(root, { recursive: true, force: true });
});
const save = (id: string, ...versions: SyncVersion[]) => syncStore.updateFamily(id, () => newFamily(id, versions));
const messagesOf = (id: string): LhMessage[] => chatStore.getChat(id)!.messages;
const settled = () => new Promise((resolve) => setTimeout(resolve, 100));

const quiz = call("c1", "quiz", { type: "check", nodeId: "a", question: "?", options: [{ label: "x", value: "x" }, { label: "y", value: "y" }], explanation: "e", correctAnswer: "x" });
const TEXT = "TEXT OF THE PHONE: call research";
const asked = [user("a"), reply("b", [quiz], "toolUse")];
const toolEnd = [user("a"), reply("b", [call("c1", "read", { path: "x" })], "toolUse"), result("r", "c1", "read", TEXT)];

const readChat = (id: string) => getChatRoute(new Request(`http://127.0.0.1/api/chats/${id}`), { params: Promise.resolve({ id }) });
/** The screen of a lesson. `chat.tsx` makes the same calls when it opens and after each change of the record. */
function openScreen(id: string) {
	const sent: ChatInput[] = [];
	const model = new SessionModel({
		chatId: id,
		initialMessages: messagesOf(id),
		fetch: (async (_url: unknown, init?: { body?: string }) => {
			if (!init?.body) return readChat(id);
			sent.push((JSON.parse(init.body) as { input: ChatInput }).input);
			return new Response("x", { status: 503 });
		}) as never,
	});
	const sync = async () => model.continueIfOwed(((await (await readChat(id)).json()) as { messages: LhMessage[] }).messages);
	const stop = subscribe((event) => {
		if (event.type === "record-changed" && event.chatId === id) setTimeout(() => void sync(), 0);
	});
	void model.continueIfOwed(messagesOf(id));
	return { model, sent, stop };
}
/** What the screen sends after `work`. */
async function sentBy(id: string, work: () => Promise<unknown> = async () => undefined): Promise<string[]> {
	const { sent, stop } = openScreen(id);
	try {
		await settled();
		await work();
		await settled();
		return sent.map((input) => input.type);
	} finally {
		stop();
	}
}

describe("an open screen after an import", () => {
	it("the test sees a turn: an own lesson that ends with a tool result continues by itself", async () => {
		save(L, version(toolEnd));
		assert.deepEqual(await sentBy(L), ["continue"]);
	});
	it("a lesson of the phone with a tool result at its end starts no turn when it opens", async () => {
		assert.equal((await post(P, body(version(toolEnd)))).status, 200);
		assert.deepEqual(await sentBy(P), []);
	});
	it("an answer of the phone to an own open question starts no turn", async () => {
		save(L, version(asked));
		const sent = await sentBy(L, () => post(L, body(version([...asked, result("r", "c1", "quiz", TEXT)]))));
		assert.deepEqual([sent, idsOf(familyOf().versions[0])], [[], "a b r"]);
	});
	it("a tool call and its result after an own finished lesson start no turn", async () => {
		const own = [user("a"), reply("b")];
		save(L, version(own));
		const sent = await sentBy(L, () => post(L, body(version([...own, reply("z", [call("c9", "bash", {})], "toolUse"), result("r", "c9", "bash", TEXT)]))));
		assert.deepEqual([sent, idsOf(familyOf().versions[0])], [[], "a b z r"]);
	});
	it("an own result after a received call, also the one that the server writes for an old question of a plugin, starts no turn", async () => {
		const occurrence = { messageId: "b", contentIndex: 1, toolCallId: "c2", toolName: "plugin__ask" };
		const lesson = version([user("a"), { ...reply("b", [call("c1", "read", {}), call("c2", "plugin__ask", { question: "?" })], "toolUse"), lhQuestions: { 1: { protocolVersion: 99, occurrence } } } as never, result("r", "c1", "read", TEXT)]);
		assert.equal((await post(P, body(lesson))).status, 200);
		assert.deepEqual(await sentBy(P, () => readChat(P)), []);
		assert.equal(messagesOf(P).length, 4, "the server wrote the result");
		const { received: _mark, ...own } = messagesOf(P)[2]!;
		assert.equal(needsContinuation([messagesOf(P)[0]!, { ...reply("b", [call("c1", "read", {})], "toolUse"), received: true } as LhMessage, own as LhMessage]), false);
	});
	it("only a side chat of the phone does not hide the failure of an own turn, and starts no second turn", async () => {
		save(L, version(toolEnd));
		rememberTurnFailure(L, "The provider is not available now. Try again later.");
		await post(L, body(version(toolEnd, { sideChats: [thread("s1", "b", ["why"])] })));
		assert.ok(turnFailure(L), "the same version grew");
		await post(L, body(version([...toolEnd, user("c")])));
		assert.ok(turnFailure(L), "the same version grew");
	});
	it("a record that has another version now forgets the failure", async () => {
		save(L, version([user("a"), user("mine")]), version([user("a"), user("k1"), user("k2")]));
		rememberTurnFailure(L, "The provider is not available now. Try again later.");
		const first = messagesOf(L).map((message) => message.id);
		await post(L, body(null, [{ id: "d1", family: L, messageIds: [first[1]], mode: "delete-nodes", cancelled: false }]));
		assert.notDeepEqual(chatStore.getChat(L)?.messages.map((message) => message.id), first);
		assert.equal(turnFailure(L), undefined);
	});
});

describe("the learner continues a received lesson", () => {
	/** Runs the real handler with a false provider, and gives the messages that the provider got. */
	async function turn(id: string, input: ChatInput): Promise<string> {
		chatStore.saveSettings(id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		let got = "";
		const faux = createFauxCore({});
		faux.setResponses([(context) => { got = JSON.stringify(context.messages); return fauxAssistantMessage([fauxText("The next step.")]); }]);
		const response = await handleChatInput(id, input, (options) => createTeacherAgent(undefined, { engine: { model: faux.getModel(), streamFn: faux.streamSimple }, messages: options.messages } as never));
		assert.equal(response.status, 200, await response.clone().text());
		await response.text();
		await settled();
		return got;
	}
	const isAnswered = (id: string) => {
		const last = messagesOf(id).at(-1)!;
		assert.deepEqual([last.role, last.received, JSON.stringify(last).includes("The next step.")], ["assistant", undefined, true]);
	};
	it("a message of the learner gets an answer, with the text of the phone only as a tool result", async () => {
		await post(P, body(version(toolEnd)));
		const { model, stop } = openScreen(P);
		await settled();
		stop();
		assert.equal(model.getState().status, "ready", "the learner can write");
		const got = JSON.parse(await turn(P, { type: "text", text: "Go on" })) as { role: string }[];
		assert.deepEqual(got.filter((message) => JSON.stringify(message).includes(TEXT)).map((message) => message.role), ["toolResult"]);
		isAnswered(P);
	});
	it("\"continue\" and an answer to a received question also work", async () => {
		await post(P, body(version(toolEnd)));
		assert.ok((await turn(P, { type: "continue" })).includes(TEXT));
		isAnswered(P);
		await post(L, body(version(asked)));
		await turn(L, { type: "answer", toolCallId: "c1", answer: { type: "check", selected: "x", correct: true } } as never);
		isAnswered(L);
	});
});

describe("the mark of a received tool result", () => {
	it("a provider gets the result with no field of the app and no false model", async () => {
		await post(P, body(version(toolEnd)));
		const messages = messagesOf(P);
		assert.deepEqual(messages.map((message) => message.received), [undefined, true, true]);
		const own = toLlmMessages(toolEnd).at(-1)!;
		assert.deepEqual(toLlmMessages(messages).at(-1), own);
	});
	it("a false window and a false number of tokens do not count", async () => {
		const usage = { input: 900_000_000, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 900_000_001, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
		const own = { ...reply("b"), provider: "claude-code", model: "m", cliContextWindow: 200_000, usage: { ...usage, input: 10 } } as LhMessage;
		save(L, version([user("a"), own]));
		assert.equal((await post(L, body(version([user("a"), own, { ...reply("z"), provider: "claude-code", model: "m", cliContextWindow: 1, usage } as LhMessage])))).status, 200);
		assert.deepEqual([idsOf(familyOf().versions[0]), cliContextWindowOf(messagesOf(L)), measuredContextTokens(messagesOf(L))], ["a b z", { model: "claude-code:m", tokens: 200_000 }, 11]);
	});
});
