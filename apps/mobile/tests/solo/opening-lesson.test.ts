/**
 * ADR 0005, section 2: to open a lesson never writes to it. And section 3: the
 * lesson code of the phone marks its new messages, and no provider gets a mark.
 */
import {
	chatGPTEngine,
	chatGPTModel,
	configureChatGPT,
	keyEngine,
	providerModels,
} from "lh-solo-engine";

import type { LhMessage } from "@/lib/shared";

import { makeTestStore } from "../helpers/local-store";
import { call, say } from "../helpers/scripted-engine";
import { learner, soloApp, teacher } from "../helpers/solo-app";
import { body, dump, FAMILY, MAC, users, version } from "../helpers/sync-records";

let store: ReturnType<typeof makeTestStore>;
beforeEach(() => {
	store = makeTestStore();
	jest.spyOn(console, "warn").mockImplementation(() => {});
	jest.spyOn(console, "error").mockImplementation(() => {});
	jest.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
	jest.restoreAllMocks();
	store.close();
});

const text = (content = "Teach me the tides") => ({ type: "text", text: content });
const DONE = call("probe_done", { assessment: { strands: [] } });
const marks = (messages: readonly LhMessage[]) => messages.map((m) => m.madeOn);
function lesson(messages: LhMessage[]): string {
	const { id } = store.chats.createChat("Tides");
	store.chats.saveMessages(id, messages);
	return id;
}
const now = Date.now();
const probeEnded = (): LhMessage[] =>
	[
		learner("u1", now),
		{ ...teacher("t1", now)[0], stopReason: "toolUse", content: [DONE] },
		{
			...{ id: "r1", role: "toolResult", toolName: "probe_done", isError: false, timestamp: now },
			toolCallId: (DONE as { id: string }).id,
			content: [{ type: "text", text: "ok" }],
		},
	] as unknown as LhMessage[];

it.each([
	["a message with no reply", () => [learner("u1", now)], 2],
	["a probe that ended with no teacher", probeEnded, 5],
])(
	"to open a lesson with %s shows Try again and writes nothing",
	async (_name, messages, shown) => {
		const id = lesson(messages());
		const before = dump(store);
		const a = soloApp(store);
		const first = await a.messages(id);
		expect(first).toHaveLength(shown);
		expect(first.at(-1)).toMatchObject({ role: "assistant", stopReason: "error" });
		// The same reply at each read, or the screen draws it again and again.
		expect(await a.messages(id)).toEqual(first);
		await a.read("/api/chats");
		await a.read(`/api/chats/${id}?view=stats`);
		expect(dump(store)).toEqual(before);
	},
);

it("Try again saves the reply that stopped and the new reply", async () => {
	const id = lesson([learner("u1", now)]);
	const a = soloApp(store, [[say("Hello.")]]);
	const [, stopped] = await a.messages(id);
	expect((await a.send(id, { type: "retry" })).status).toBe(200);
	await a.settled(id);
	const saved = store.chats.getChat(id)!.messages;
	expect(saved.map((m) => m.id).slice(0, 2)).toEqual(["u1", stopped!.id]);
	expect(JSON.stringify(saved.at(-1))).toContain("Hello.");
	expect(JSON.stringify(a.contexts[0])).not.toContain("The reply stopped");
	expect(await a.messages(id)).toEqual(saved);
});

it("Try again after a probe that ended saves the start of the teacher", async () => {
	const id = lesson(probeEnded());
	const a = soloApp(store, [[say("Here is the plan.")]]);
	await a.messages(id);
	expect((await a.send(id, { type: "retry" })).status).toBe(200);
	await a.settled(id);
	const saved = store.chats.getChat(id)!.messages;
	expect(saved.filter((m) => m.role === "custom" && m.customType === "probe-handoff")).toHaveLength(
		1,
	);
	expect(JSON.stringify(saved.at(-1))).toContain("Here is the plan.");
});

it("a refused Try again saves nothing, and the learner can try again", async () => {
	const id = lesson([learner("u1", now)]);
	const before = dump(store);
	const a = soloApp(store, [], { openEngine: () => Promise.reject(new Error("no model")) });
	await a.messages(id);
	expect((await a.send(id, { type: "retry" })).status).toBe(500);
	expect(dump(store)).toEqual(before);
	expect((await a.messages(id)).at(-1)).toMatchObject({ stopReason: "error" });
});

it("a switch on a message does not save the reply that only the screen shows", async () => {
	const id = lesson([learner("u1", now)]);
	const a = soloApp(store);
	await a.messages(id);
	await a.post(`/api/chats/${id}/artifact-ui`, { input: { messageId: "u1", inverted: true } });
	expect(store.chats.getChat(id)!.messages.map((m) => m.id)).toEqual(["u1"]);
	expect(await a.messages(id)).toHaveLength(2);
});

it("each new message has the mark of the phone", async () => {
	const a = soloApp(store, [[say("One.")], [say("Two.")]]);
	const { body: made } = await a.post("/api/chats", { title: "Tides" });
	const id = made.id as string;
	await a.send(id, text());
	await a.settled(id);
	await a.send(id, text("Go on"));
	await a.settled(id);
	const saved = store.chats.getChat(id)!.messages;
	expect(saved).toHaveLength(4);
	expect(new Set(marks(saved))).toEqual(new Set(["phone"]));
});

it("a message of a computer keeps its own mark when the phone continues the lesson", async () => {
	store.sync.families.receive(FAMILY, body([version(users("a", "b"))]), MAC);
	const a = soloApp(store, [[say("One.")]]);
	await a.send(FAMILY, text());
	await a.settled(FAMILY);
	const saved = store.chats.getChat(FAMILY)!.messages;
	expect(marks(saved.filter((m) => ["a", "b"].includes(m.id)))).toEqual([undefined, undefined]);
	expect(marks(saved.filter((m) => m.role === "assistant" && m.stopReason === "stop"))).toEqual([
		"phone",
	]);
});

describe("no provider gets a mark", () => {
	/** One model for each kind of request, and the ChatGPT plan. */
	const byApi = new Map(
		["anthropic", "google", "groq", "xai", "openai", "mistral"].flatMap((provider) =>
			providerModels(provider)
				.slice(0, 1)
				.map((model) => [`${provider} (${model.api})`, model] as const),
		),
	);
	const refuse = (sent: string[]) =>
		(async (_input: RequestInfo | URL, init?: RequestInit) => {
			const raw = init?.body;
			sent.push(typeof raw === "string" ? raw : new TextDecoder().decode(raw as Uint8Array));
			return new Response('{"error":{"message":"stop"}}', { status: 400 });
		}) as typeof fetch;

	async function bodyOf(engineWith: (doFetch: typeof fetch) => ReturnType<typeof keyEngine>) {
		const sent: string[] = [];
		const id = lesson([
			{ ...learner("u1", now, "The first question"), madeOn: "phone" },
			...teacher("t1", now, "a").map((m) => ({ ...m, madeOn: "phone" as const })),
			...teacher("t2", now).map((m) => ({ ...m, received: true as const })),
		]);
		const a = soloApp(store, [], { openEngine: async () => engineWith(refuse(sent)) });
		await a.send(id, text("The second question"));
		await a.settled(id);
		return sent[0];
	}

	it.each([...byApi])("%s", async (_name, model) => {
		const sent = await bodyOf((doFetch) => keyEngine(model, "test-key", doFetch));
		// The request has the whole lesson, so a mark could be in it.
		for (const part of ["The first question", "The second question", "Text of t2"])
			expect(sent).toContain(part);
		expect(sent).not.toMatch(/"(madeOn|received)":/);
	});

	it("the ChatGPT plan", async () => {
		configureChatGPT(async () => "test-token");
		const sent = await bodyOf((doFetch) => chatGPTEngine(chatGPTModel("gpt-5.5")!, doFetch));
		expect(sent).toContain("The second question");
		expect(sent).not.toMatch(/"(madeOn|received)":/);
	});
});
