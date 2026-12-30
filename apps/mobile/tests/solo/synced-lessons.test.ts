/** A lesson from a sync works on this phone with no computer (ADR 0005, slice S3). */
import { createLessonTurns } from "@/solo/lesson-turns";
import { createLocalFetch } from "@/solo/local-fetch";
import { createSessionMirror } from "@/store/mirror";
import { buildProbeHandoffSteer, type LhMessage } from "@/lib/shared";

import { makeTestStore } from "../helpers/local-store";
import { call, say, scriptedEngine } from "../helpers/scripted-engine";
import {
	body,
	deleteOf,
	dump,
	FAMILY,
	familyOf,
	MAC,
	OTHER,
	users,
	version,
	type TestStore,
} from "../helpers/sync-records";

let store: TestStore;
beforeEach(() => {
	store = makeTestStore();
	jest.spyOn(console, "info").mockImplementation(() => {});
	store.sync.families.receive(FAMILY, body([version(users("a", "b"))]), MAC);
});
afterEach(() => {
	jest.restoreAllMocks();
	store.close();
});

function app(...texts: string[]) {
	const script = scriptedEngine(texts.map((text) => [say(text)]));
	const turns = createLessonTurns({
		store,
		openEngine: async () => script.engine,
		updateFlushMs: 1,
	});
	const fetch = createLocalFetch(store, turns);
	return {
		turns,
		fetch,
		read: async (path: string) => (await (await fetch(path)).json()) as Record<string, never>,
	};
}
const node = {
	id: "n_000000000001",
	name: "Idea",
	statement: "S",
	aliases: [],
	createdAt: "2026-11-20T10:00:00.000Z",
	provenance: [{ chatId: FAMILY, messageId: "a" }],
};

it("shows a synced lesson and continues it, and does not show a mirror copy", async () => {
	store.chats.importChat(
		{ id: OTHER, title: "Copy", createdAt: "x", updatedAt: "x", messages: [] },
		"mirror",
	);
	const a = app("The answer.");
	const { chats } = (await a.read("/api/chats")) as unknown as { chats: { id: string }[] };
	expect(chats.map((c) => c.id)).toEqual([FAMILY]);
	expect((await a.fetch(`/api/chats/${OTHER}`)).status).toBe(404);
	expect(await a.read(`/api/chats/${FAMILY}`)).toMatchObject({ title: "From the Mac" });

	const input = { type: "text", text: "More, please" };
	const sent = await a.fetch("/api/chat", {
		method: "POST",
		body: JSON.stringify({ chatId: FAMILY, input }),
	});
	expect(sent.status).toBe(200);
	for (let i = 0; i < 500 && a.turns.running(FAMILY); i++)
		await new Promise((r) => setTimeout(r, 2));
	const record = store.chats.getChat(FAMILY)!;
	expect(record.messages.slice(0, 2)).toEqual(users("a", "b"));
	expect(JSON.stringify(record.messages.at(-1))).toContain("The answer.");
	expect(familyOf(store).versions).toHaveLength(1);
	expect(familyOf(store).versions[0]!.carrier).toBeUndefined();
	expect(store.outbox.has("chat", FAMILY)).toBe(true);
});

it("the graph of the phone does not show the ideas of a deleted lesson", async () => {
	store.graph.appendNode(node);
	const a = app();
	const names = async () =>
		((await a.read("/api/graph")) as unknown as { nodes: { name: string }[] }).nodes.map(
			(n) => n.name,
		);
	expect(await names()).toEqual(["Idea"]);
	store.chats.deleteChat(FAMILY, "delete-nodes");
	expect(await names()).toEqual([]);
	expect(store.graph.readNodes()).toHaveLength(1);
});

it("an assistant of a synced lesson starts again when the app opens", async () => {
	const job = store.jobs.createJob({ kind: "demo", chatId: FAMILY, toolCallId: "c" });
	const a = app();
	a.turns.assistants.resume();
	// With no input, the runner cannot build it. The job has an end, so the app started it.
	await new Promise((r) => setTimeout(r, 30));
	expect(store.jobs.getJob(job.id)!.updatedAt).not.toBe(job.updatedAt);
	a.turns.assistants.pause();
});

it("a job of a lesson in the Trash stays, also when its assistant still works", async () => {
	const job = store.jobs.createJob({ kind: "demo", chatId: FAMILY, toolCallId: "c" });
	const a = app();
	a.turns.assistants.resume();
	store.chats.deleteChat(FAMILY);
	await new Promise((r) => setTimeout(r, 30));
	expect(store.jobs.getJob(job.id)).not.toBeNull();
	a.turns.assistants.pause();
	store.sync.families.restore(store.sync.families.trash());
	expect(store.jobs.listJobs(FAMILY)).toHaveLength(1);
});

it("the mirror of a second computer changes no synced lesson, also with an empty list", () => {
	store.sync.families.receive(OTHER, body([], [deleteOf(OTHER, ["z"])]), MAC);
	const before = dump(store);
	const tasks: (() => void)[] = [];
	const mirror = createSessionMirror({
		open: () => store,
		schedule: (task) => tasks.push(task),
		log: (message, error) => {
			throw new Error(message, { cause: error });
		},
	});
	const copy = { id: FAMILY, title: "False", createdAt: "x", updatedAt: "x" };
	mirror.record(FAMILY, { ...copy, messages: [] });
	mirror.list({ chats: [{ ...copy, kind: "teach", messageCount: 0, phase: "teach" }] });
	tasks.splice(0).forEach((task) => task());
	expect(dump(store)).toEqual(before);
	mirror.list({ chats: [] });
	tasks.splice(0).forEach((task) => task());
	expect(dump(store)).toEqual(before);
});

it("opens a copy whose probe ended: the handoff has the id of the family, so nothing is added", async () => {
	const done = call("probe_done", {}) as { id: string };
	const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	const usage = { ...zero, totalTokens: 0, cost: { ...zero, total: 0 } };
	const reply = (id: string, content: object[], stopReason: string) =>
		({
			...{ id, role: "assistant", content, stopReason, timestamp: 1 },
			...{ api: "openai-responses", provider: "chatgpt", model: "gpt-5.5", usage },
		}) as unknown as LhMessage;
	const copy = [
		...users("a", "c"),
		reply("d", [done], "toolUse"),
		{
			id: "e",
			role: "toolResult",
			toolCallId: done.id,
			toolName: "probe_done",
			content: [{ type: "text", text: "ok" }],
			isError: false,
			timestamp: 1,
		} as unknown as LhMessage,
		buildProbeHandoffSteer(FAMILY),
		reply("f", [{ type: "text", text: "Ready." }], "stop"),
	];
	expect(store.sync.families.receive(FAMILY, body([version(copy)]), MAC)).toMatchObject({
		ok: true,
	});
	const { chats } = (await app().read("/api/chats")) as unknown as { chats: { id: string }[] };
	const id = chats.map((chat) => chat.id).find((other) => other !== FAMILY)!;
	const before = store.chats.getChat(id)!.messages;
	expect(before.map((m) => m.id)).toEqual(["a", "c", "d", "e", `steer_probe_${FAMILY}`, "f"]);
	// The screen shows the same messages: no failed reply, and no Try again.
	const shown = (await app().read(`/api/chats/${id}`)) as unknown as { messages: LhMessage[] };
	expect(shown.messages.map((m) => m.id)).toEqual(before.map((m) => m.id));
	expect(store.chats.getChat(id)!.messages.map((m) => m.id)).toEqual(before.map((m) => m.id));
});
