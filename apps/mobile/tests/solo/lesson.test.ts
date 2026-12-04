/**
 * The first solo lesson (issue 12, slice A) with the desktop's engine, a real
 * SQLite store and scripted replies: the whole cycle, and each error state of
 * docs/ISSUES.md.
 */
import { SessionModel } from "@orbitutor/core/session-core";

import { createLessonTurns, SoloRefusal, type LessonTurnsDeps } from "@/solo/lesson-turns";
import { createLocalFetch } from "@/solo/local-fetch";
import { describeError } from "@/lib/user-error";
import type { LhMessage } from "@/lib/shared";

import { makeTestStore } from "../helpers/local-store";
import { call, QUESTION, say, scriptedEngine, type Scripted } from "../helpers/scripted-engine";

const ANSWER = {
	kind: "quiz",
	questionText: QUESTION.question,
	dontKnow: false,
	answers: ["a"],
	answeredAt: "2026-12-04T10:00:00.000Z",
};
const PLAN = "graph TD\n  pull[The pull of the Moon] --> bulge[Two bulges]";
const DONE = call("probe_done", {
	assessment: { strands: [{ strand: "Tides", assessment: "Knows that the Moon pulls the sea." }] },
});

let store: ReturnType<typeof makeTestStore>;
beforeEach(() => void (store = makeTestStore()));
afterEach(() => store.close());

function app(replies: Scripted[], deps: Partial<LessonTurnsDeps> = {}) {
	const script = scriptedEngine(replies);
	const turns = createLessonTurns({
		store,
		openEngine: async () => script.engine,
		updateFlushMs: 1,
		...deps,
	});
	const fetch = createLocalFetch(store, turns);
	const post = (path: string, body: unknown) =>
		fetch(path, { method: "POST", body: JSON.stringify(body) });
	return {
		...script,
		turns,
		fetch,
		post,
		async create(title = "Teach me the tides") {
			const res = await post("/api/chats", { title });
			return ((await res.json()) as { id: string }).id;
		},
		send: (chatId: string, input: unknown) => post("/api/chat", { chatId, input }),
		record: async (id: string) =>
			(await (await fetch(`/api/chats/${id}`)).json()) as {
				messages: LhMessage[];
				turnError?: string;
				turns: unknown[];
				tree?: unknown;
			},
		async settled(id: string) {
			// The teacher starts a moment after the probe's turn ends.
			for (let i = 0, idle = 0; i < 500 && idle < 5; i++) {
				await new Promise((r) => setTimeout(r, 2));
				idle = turns.running(id) ? 0 : idle + 1;
			}
			expect(turns.running(id)).toBe(false);
		},
	};
}

const text = (content = "Teach me the tides") => ({ type: "text", text: content });
const toolsOf = (context: unknown) => {
	const [system] = (context as { messages: { toolsAdded: { name: string }[] }[] }).messages;
	return system!.toolsAdded.map((t) => t.name);
};
const lastCall = (messages: LhMessage[]) => {
	const reply = messages.findLast((m) => m.role === "assistant");
	const block = reply?.role === "assistant" && reply.content.findLast((b) => b.type === "toolCall");
	return block && block.type === "toolCall" ? block : null;
};

it("teaches a whole cycle: probe, answer, plan, lesson and check", async () => {
	const a = app([
		[say("First a question."), call("probe", QUESTION)],
		[DONE],
		[say("Now I make your map.")],
		[call("plan_init", { mermaid: PLAN })],
		[say("Here is the map.")],
		[say("The Moon pulls."), call("quiz", { ...QUESTION, type: "check", nodeId: "pull" })],
		[say("Right.")],
	]);
	const id = await a.create();
	expect((await a.send(id, text())).status).toBe(200);
	await a.settled(id);

	let record = await a.record(id);
	expect(toolsOf(a.contexts[0])).toContain("probe_done");
	const probe = lastCall(record.messages)!;
	expect(probe.name).toBe("probe");
	expect(a.replies).toHaveLength(6); // the turn waits for the learner

	await a.send(id, { type: "answer", toolCallId: probe.id, answer: ANSWER });
	await a.settled(id);
	record = await a.record(id);
	// The teacher started by itself after the probe, and it saved the plan.
	expect(record.messages.some((m) => m.role === "custom" && m.customType === "probe-handoff")).toBe(
		true,
	);
	expect(record.messages.some((m) => m.role === "custom" && m.customType === "plan-block")).toBe(
		true,
	);
	expect(JSON.stringify(record.tree)).toContain("The pull of the Moon");

	await a.send(id, text("Start."));
	await a.settled(id);
	const quiz = lastCall((await a.record(id)).messages)!;
	expect(quiz.name).toBe("quiz");
	await a.send(id, { type: "answer", toolCallId: quiz.id, answer: ANSWER });
	await a.settled(id);
	record = await a.record(id);
	expect(JSON.stringify(record.messages.at(-1))).toContain("Right.");
	expect(record.turns).toHaveLength(5);
	expect(a.replies).toHaveLength(0);

	// Another app run reads the same session.
	expect((await app([]).record(id)).messages).toEqual(record.messages);
	const list = (await (await a.fetch("/api/chats")).json()) as { chats: { id: string }[] };
	expect(list.chats.map((c) => c.id)).toEqual([id]);
});

it("works with the shared SessionModel, with a live reply", async () => {
	const a = app([[say("First a question."), call("probe", QUESTION)]]);
	const id = await a.create();
	const model = new SessionModel({ chatId: id, initialMessages: [], fetch: a.fetch, pollMs: 5 });
	await model.send(text() as never);
	const state = model.getState();
	expect(state.error).toBeNull();
	expect(state.status).toBe("ready");
	expect(lastCall(state.nativeMessages)?.name).toBe("probe");
});

it.each(["signIn", "network", "noModel"] as const)(
	"refuses before it saves anything: %s",
	async (code) => {
		const a = app([], { openEngine: () => Promise.reject(new SoloRefusal(code)) });
		const id = await a.create();
		const res = await a.send(id, text());
		expect(res.status).toBe(503);
		expect((await a.record(id)).messages).toEqual([]);
		const log = jest.fn();
		describeError({ message: await res.text() }, log);
		expect(log).not.toHaveBeenCalled();
	},
);

it("keeps the learner's text when the reply fails, and tries again", async () => {
	const a = app([{ error: "ChatGPT plan usage limit reached. No." }, [say("Hello.")]]);
	const id = await a.create();
	await a.send(id, text());
	await a.settled(id);
	expect((await a.record(id)).messages.map((m) => m.role)).toEqual(["user", "assistant"]);
	expect((await a.send(id, { type: "retry" })).status).toBe(200);
	await a.settled(id);
	const { messages } = await a.record(id);
	expect(messages).toHaveLength(3); // the failed reply stays in the record
	expect(JSON.stringify(messages.at(-1))).toContain("Hello.");
});

it("shows Try again for a reply that stopped with the app, and starts no turn", async () => {
	const first = app([new Promise(() => {})]);
	const id = await first.create();
	await first.send(id, text());

	const next = app([[say("Hello.")]]);
	const { messages } = await next.record(id);
	expect(messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "error" });
	expect(next.contexts).toHaveLength(0);
	expect((await next.record(id)).messages).toHaveLength(2); // only once
	await next.send(id, { type: "retry" });
	await next.settled(id);
	expect(JSON.stringify((await next.record(id)).messages.at(-1))).toContain("Hello.");
});

it("starts the teacher with Try again when the app closed after the probe", async () => {
	const first = app([[DONE], [say("Now the map.")], new Promise(() => {})]);
	const id = await first.create();
	await first.send(id, text());
	await new Promise((r) => setTimeout(r, 50));

	const next = app([[say("Here is the map.")]]);
	expect((await next.record(id)).messages.at(-1)).toMatchObject({ stopReason: "error" });
	await next.send(id, { type: "retry" });
	await next.settled(id);
	expect(toolsOf(next.contexts[0])).toContain("plan_init");
});

it("offers Try again when the teacher cannot start after the probe", async () => {
	let refuse = false;
	const script = scriptedEngine([[DONE], [say("Now the map.")], [say("Here is the map.")]]);
	const a = app([], {
		openEngine: async () => {
			if (refuse) throw new SoloRefusal("network");
			refuse = true;
			return script.engine;
		},
	});
	const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
	const id = await a.create();
	await a.send(id, text());
	await a.settled(id);
	const record = await a.record(id);
	expect(record.turnError).toBe("solo:network");
	expect(record.messages.at(-1)).toMatchObject({ stopReason: "error" });
	refuse = false;
	await a.send(id, { type: "retry" });
	await a.settled(id);
	expect(JSON.stringify((await a.record(id)).messages.at(-1))).toContain("Here is the map.");
	warn.mockRestore();
});

it("starts no turn when the input cannot be saved", async () => {
	const a = app([[say("Hello.")]]);
	const id = await a.create();
	jest.spyOn(store.chats, "saveMessages").mockImplementation(() => {
		throw new Error("disk full");
	});
	const res = await a.send(id, text());
	expect([res.status, await res.text()]).toEqual([503, '{"error":"solo:save"}']);
	expect(a.contexts).toHaveLength(0);
});

it("says that the reply could not be saved", async () => {
	let finish = (_: ReturnType<typeof say>[]) => {};
	const a = app([new Promise((done) => (finish = done))]);
	const id = await a.create();
	await a.send(id, text());
	const error = jest.spyOn(console, "error").mockImplementation(() => {});
	const save = jest.spyOn(store.chats, "saveMessages").mockImplementation(() => {
		throw new Error("disk full");
	});
	finish([say("Hello.")]);
	await a.settled(id);
	save.mockRestore();
	error.mockRestore();
	expect((await a.record(id)).turnError).toBe("The reply could not be saved.");
});

it("runs one turn at a time, takes a message during it, and stops it", async () => {
	const a = app([new Promise(() => {}), [say("And now this.")]]);
	const id = await a.create();
	await a.send(id, text());
	expect((await a.send(id, text("Again"))).status).toBe(409);
	const steer = { input: { type: "steer", id: "steer_1", text: "Wait" } };
	expect((await a.post(`/api/chats/${id}/steer`, steer)).status).toBe(200);
	expect((await a.post("/api/activity/abort", { kind: "turn", id })).status).toBe(200);
	await a.settled(id);
	expect((await a.post("/api/activity/abort", { kind: "turn", id })).status).toBe(409);
	expect((await a.post(`/api/chats/${id}/steer`, steer)).status).toBe(409);
	// The message that no reply took goes with the next one.
	await a.send(id, text("Go on"));
	await a.settled(id);
	expect((await a.record(id)).messages.some((m) => m.id === "steer_1")).toBe(true);
});

it("dismisses a question with no reply from the teacher", async () => {
	const a = app([[call("probe", QUESTION)]]);
	const id = await a.create();
	await a.send(id, text());
	await a.settled(id);
	const probe = lastCall((await a.record(id)).messages)!;
	const answer = { ...ANSWER, dismissed: true, answers: [] };
	const res = await a.post(`/api/chats/${id}/dismiss`, {
		input: { type: "dismiss", toolCallId: probe.id, answer },
	});
	expect(res.status).toBe(200);
	expect((await a.record(id)).messages.at(-1)).toMatchObject({ role: "toolResult" });
	// The next app run does not see a stopped reply here.
	expect((await app([]).record(id)).messages.at(-1)).toMatchObject({ role: "toolResult" });
});

it("refuses the features that are not on the phone yet", async () => {
	const a = app([]);
	const res = await a.post("/api/chats", { title: "x", kind: "practice" });
	expect(await res.json()).toEqual({ error: "solo:notYet" });
	expect((await a.post("/api/graph/sources", {})).status).toBe(503);
});

it("does not show the sessions that the phone copied from the Mac", async () => {
	const a = app([]);
	const id = await a.create();
	const record = store.chats.getChat(id)!;
	store.chats.importChat({ ...record, id: "chat_mac" }, "mirror");
	const list = (await (await a.fetch("/api/chats")).json()) as { chats: { id: string }[] };
	expect(list.chats.map((c) => c.id)).toEqual([id]);
	expect((await a.fetch("/api/chats/chat_mac")).status).toBe(404);
});

it("sends the app's events until the request ends", async () => {
	const a = app([]);
	const stop = new AbortController();
	const res = await a.fetch("/api/events", { signal: stop.signal });
	const reader = res.body!.getReader();
	await a.create();
	const { value } = await reader.read();
	expect(new TextDecoder().decode(value)).toBe("event: chats-changed\ndata: {}\n\n");
	stop.abort();
	await expect(reader.read()).rejects.toThrow();
});
