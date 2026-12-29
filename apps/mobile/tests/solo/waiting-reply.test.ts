/** The learner and a reply that waits, stops or cannot be saved, on this phone. */
import { deleteSession } from "@/lib/sessions";
import { endsInFailedTurn } from "@/lib/shared";
import { describeError } from "@/lib/user-error";

import { makeTestStore } from "../helpers/local-store";
import { call, say } from "../helpers/scripted-engine";
import { learner, soloApp, summaryApp, teacher } from "../helpers/solo-app";
import { dump } from "../helpers/sync-records";

let store: ReturnType<typeof makeTestStore>;
beforeEach(() => {
	store = makeTestStore();
	for (const level of ["warn", "error", "info"] as const)
		jest.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
	jest.restoreAllMocks();
	store.close();
});

const text = (content = "Go on") => ({ type: "text", text: content });
const soon = () => new Promise((done) => setTimeout(done, 10));
function lesson(): string {
	const { id } = store.chats.createChat("Tides");
	store.chats.saveMessages(id, [learner("u1", 1), ...teacher("t1", 2)]);
	return id;
}
const refusalOf = (a: ReturnType<typeof soloApp>, id: string) =>
	deleteSession(a.fetch, id, "preserve-graph").then(
		() => "deleted",
		(e: unknown) => describeError(e),
	);
const stop = (a: ReturnType<typeof soloApp>, id: string) =>
	a.post("/api/activity/abort", { kind: "turn", id });
const saved = (id: string) => store.chats.getChat(id)!.messages;

/** Each input waits for its model until the test ends it. */
function waitingApp() {
	const script = soloApp(store, [[say("The Moon.")]]);
	const waits: { open(): void; refuse(): void }[] = [];
	const a = soloApp(store, [], {
		openEngine: () =>
			new Promise((done, refuse) =>
				waits.push({
					open: () => done(script.engine),
					refuse: () => refuse(new Error("no model")),
				}),
			),
	});
	return { a, waits, script };
}

it("two inputs wait and one is refused: the lesson stays, and the other message is saved", async () => {
	const id = lesson();
	const { a, waits } = waitingApp();
	const one = a.send(id, text("One"));
	const two = a.send(id, text("Two"));
	await soon();
	waits[0]!.refuse();
	expect((await one).status).toBe(500);
	expect(await refusalOf(a, id)).not.toBe("deleted");
	waits[1]!.open();
	expect((await two).status).toBe(200);
	await a.settled(id);
	expect(JSON.stringify(saved(id))).toContain('"Two"');
	expect(await refusalOf(a, id)).toBe("deleted");
});

describe("a reply that waits for its model", () => {
	it("the delete says to wait, and names no Stop", async () => {
		const id = lesson();
		const { a } = waitingApp();
		void a.send(id, text());
		await soon();
		expect(await refusalOf(a, id)).toBe(
			"The phone still finishes its work on this session. Wait a moment, and then try again.",
		);
	});

	it("Stop keeps the message, starts no reply, and gives Try again", async () => {
		const id = lesson();
		const { a, waits, script } = waitingApp();
		const sent = a.send(id, text("Why two tides?"));
		await soon();
		expect((await stop(a, id)).status).toBe(200);
		expect((await sent).status).toBe(200);
		expect(a.turns.busy(id)).toBe(false);
		expect(saved(id)).toHaveLength(3);
		expect(saved(id)[2]).toMatchObject({ role: "user", madeOn: "phone" });
		// The model comes too late.
		waits[0]!.open();
		await soon();
		expect(script.contexts).toHaveLength(0);
		expect((await a.messages(id)).at(-1)).toMatchObject({ stopReason: "error" });

		const again = a.send(id, { type: "retry" });
		await soon();
		waits[1]!.open();
		expect((await again).status).toBe(200);
		await a.settled(id);
		expect(JSON.stringify(saved(id).at(-1))).toContain("The Moon.");
	});

	it("Stop of a Try again saves nothing, and the lesson can go", async () => {
		const id = lesson();
		store.chats.saveMessages(id, [learner("u1", 1)]);
		const { a } = waitingApp();
		await a.messages(id);
		const before = dump(store);
		const again = a.send(id, { type: "retry" });
		await soon();
		expect((await stop(a, id)).status).toBe(200);
		expect((await again).status).toBe(200);
		expect(dump(store)).toEqual(before);
		expect((await a.messages(id)).at(-1)).toMatchObject({ stopReason: "error" });
		expect(await refusalOf(a, id)).toBe("deleted");
	});

	it("Stop with a full disk says that the message is not saved", async () => {
		const id = lesson();
		const waits = new Promise<never>(() => {});
		const full = () => {
			throw new Error("database or disk is full");
		};
		const a = soloApp(store, [], {
			openEngine: () => waits,
			store: { ...store, chats: { ...store.chats, saveMessages: full } },
		});
		const sent = a.send(id, text());
		await soon();
		await stop(a, id);
		expect(await sent).toEqual({ status: 503, body: { error: "solo:save" } });
		expect(a.turns.busy(id)).toBe(false);
	});
});

it("Stop during a summary keeps the message, starts no reply, and gives Try again", async () => {
	const { a, id, answer } = await summaryApp(store, [[say("Again.")]]);
	const sent = a.send(id, text("Why two tides?"));
	await soon();
	expect((await stop(a, id)).status).toBe(200);
	expect((await sent).status).toBe(200);
	answer([say("SUMMARY")]);
	for (let i = 0; i < 100 && (await a.read(`/api/chats/${id}`)).compacting; i++) await soon();
	await a.settled(id);
	const kinds = saved(id).map((m) => (m.role === "custom" ? m.customType : m.role));
	expect(kinds.slice(-2)).toEqual(["compaction", "user"]);
	// Two replies and the summary.
	expect(a.contexts).toHaveLength(3);
	expect(endsInFailedTurn(await a.messages(id))).toBe(true);
	expect((await a.send(id, { type: "retry" })).status).toBe(200);
	await a.settled(id);
	expect(JSON.stringify(saved(id).at(-1))).toContain("Again.");
});

it("Stop of a running reply is no failure: no Try again, as in the paired mode", async () => {
	const id = lesson();
	const a = soloApp(store, [new Promise(() => {})]);
	await a.send(id, text("Why two tides?"));
	expect((await stop(a, id)).status).toBe(200);
	await a.settled(id);
	const shown = await a.messages(id);
	expect(shown.at(-1)).toMatchObject({ role: "assistant", stopReason: "aborted" });
	expect(endsInFailedTurn(shown)).toBe(false);
	expect(await a.send(id, { type: "retry" })).toMatchObject({ status: 400 });
});

it("Stop of a running reply also stops the message that waits, and keeps it", async () => {
	const id = lesson();
	const { a, waits, script } = waitingApp();
	script.replies[0] = new Promise(() => {}); // the first reply runs until Stop
	script.replies.push([say("Not this one.")]);
	const one = a.send(id, text("One"));
	const two = a.send(id, text("Two"));
	await soon();
	waits[0]!.open();
	expect((await one).status).toBe(200);
	expect(a.turns.running(id)).toBe(true);
	expect((await stop(a, id)).status).toBe(200);
	waits[1]!.open(); // the model comes after the Stop
	expect((await two).status).toBe(200);
	await a.settled(id);
	expect(script.contexts).toHaveLength(1);
	const roles = saved(id).map((m) => m.role);
	expect(roles).toEqual(["user", "assistant", "user", "assistant", "user"]);
	expect(JSON.stringify(saved(id).at(-1))).toContain('"Two"');
	expect(endsInFailedTurn(await a.messages(id))).toBe(true);
});

it("Try again works after a reply that could not be saved", async () => {
	const id = lesson();
	let isFull = true;
	const saveMessages: typeof store.chats.saveMessages = (chat, messages) => {
		if (isFull && messages.at(-1)!.role === "assistant") throw new Error("disk is full");
		store.chats.saveMessages(chat, messages);
	};
	const a = soloApp(store, [[say("Lost.")], [say("Here again.")]], {
		store: { ...store, chats: { ...store.chats, saveMessages } },
	});
	await a.send(id, text());
	await a.settled(id);
	expect(a.turns.failure(id)).toBe("The reply could not be saved.");
	expect((await a.messages(id)).at(-1)).toMatchObject({ stopReason: "error" });
	expect(saved(id)).toHaveLength(3);
	isFull = false;
	expect((await a.send(id, { type: "retry" })).status).toBe(200);
	await a.settled(id);
	expect(JSON.stringify(saved(id).at(-1))).toContain("Here again.");
	expect(a.turns.failure(id)).toBeUndefined();
});

it("a dismissal saves the failed reply one time, and the screen shows it one time", async () => {
	const { id } = store.chats.createChat("Practice", "practice");
	const problem = call("problem", { statement: "Why?", mode: "recall", modelSolution: "x" });
	const problemCallId = (problem as { id: string }).id;
	const first = soloApp(store, [[problem]]);
	await first.send(id, text());
	await first.settled(id);
	const thinking = {
		...{ id: "th", role: "custom", customType: "practice-thinking", content: "The Moon" },
		...{ details: { problemCallId }, display: true, timestamp: Date.now() },
	};
	store.chats.saveMessages(id, [...saved(id), thinking as never]);
	const a = soloApp(store); // the app started again
	expect((await a.messages(id)).at(-1)).toMatchObject({ stopReason: "error" });
	const input = { type: "dismiss-problem", problemCallId };
	expect((await a.post(`/api/chats/${id}/dismiss`, { input })).status).toBe(200);
	const shown = (await a.messages(id)).map((m) => m.id);
	expect(new Set(shown).size).toBe(shown.length);
	expect(shown).toEqual(saved(id).map((m) => m.id));
});
