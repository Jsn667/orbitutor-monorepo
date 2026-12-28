/**
 * Practice, the knowledge graph and long lessons on this phone (issue 12,
 * slice B), with the desktop's engine, a real SQLite store and scripted replies.
 */
import { createLessonTurns, type LessonTurnsDeps } from "@/solo/lesson-turns";
import { createLocalFetch } from "@/solo/local-fetch";
import { parseGraphCosts, parseGraphSnapshot, readGraphStatus } from "@/lib/graph-api";
import type { LhMessage } from "@/lib/shared";

import { makeTestStore } from "../helpers/local-store";
import { call, say, scriptedEngine, type Scripted } from "../helpers/scripted-engine";

const PROBLEM = {
	statement: "Why are there two tides each day?",
	mode: "recall",
	modelSolution: "The Earth turns under two bulges.",
};
const CONCLUDE = {
	outcome: "solved",
	verdict: "Right.",
	rung: null,
	missClass: null,
	retest: false,
};

let store: ReturnType<typeof makeTestStore>;
beforeEach(() => {
	store = makeTestStore();
	jest.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
	jest.restoreAllMocks();
	store.close();
});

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
	const read = async (path: string) => (await fetch(path)).json() as Promise<unknown>;
	return {
		...script,
		turns,
		fetch,
		read,
		async create(kind?: string) {
			const res = await post("/api/chats", { title: "The tides", kind });
			return ((await res.json()) as { id: string }).id;
		},
		send: (chatId: string, input: unknown) => post("/api/chat", { chatId, input }),
		messages: async (id: string) =>
			((await read(`/api/chats/${id}`)) as { messages: LhMessage[] }).messages,
		/** No turn, no graph update and no summary runs. */
		async quiet(id: string) {
			for (let i = 0, idle = 0; i < 500 && idle < 5; i++) {
				await new Promise((r) => setTimeout(r, 2));
				const { compacting } = (await read(`/api/chats/${id}`)) as { compacting: boolean };
				const busy = turns.running(id) || compacting || (await readGraphStatus(fetch)).length > 0;
				idle = busy ? 0 : idle + 1;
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
const problemId = (messages: LhMessage[]) => {
	const reply = messages.findLast((m) => m.role === "assistant");
	const block = reply?.role === "assistant" && reply.content.find((b) => b.type === "toolCall");
	if (!block || block.type !== "toolCall") throw new Error("no problem");
	return block.id;
};

describe("practice", () => {
	it("poses a problem, takes the thinking, concludes and poses the next one", async () => {
		const a = app(
			[
				[call("problem", PROBLEM)],
				[call("conclude", CONCLUDE)],
				[say("Well done.")],
				[call("problem", PROBLEM)],
			],
			{ limits: { graph: 1, context: 150_000 } },
		);
		const id = await a.create("practice");
		await a.send(id, text("The tides"));
		await a.quiet(id);
		const tools = toolsOf(a.contexts[0]);
		expect(tools).toEqual(
			expect.arrayContaining(["problem", "conclude", "list_sessions", "list_propositions"]),
		);
		expect(tools).not.toEqual(expect.arrayContaining(["read"]));

		const problemCallId = problemId(await a.messages(id));
		await a.send(id, { type: "thinking", problemCallId, text: "The Earth turns." });
		await a.quiet(id);
		expect((await a.send(id, { type: "next" })).status).toBe(200);
		await a.quiet(id);
		expect(a.replies).toHaveLength(0); // practice does not update the graph
		const { chats } = (await a.read("/api/chats")) as { chats: unknown[] };
		expect(chats).toEqual([expect.objectContaining({ id, kind: "practice" })]);
	});

	it("shows Try again when the app closed during a reply", async () => {
		const first = app([[call("problem", PROBLEM)], new Promise(() => {})]);
		const id = await first.create("practice");
		await first.send(id, text());
		await first.quiet(id);
		const problemCallId = problemId(await first.messages(id));
		await first.send(id, { type: "thinking", problemCallId, text: "The Earth turns." });

		const next = app([[call("conclude", CONCLUDE)], [say("Well done.")]]);
		expect((await next.messages(id)).at(-1)).toMatchObject({ stopReason: "error" });
		expect((await next.send(id, { type: "retry" })).status).toBe(200);
		await next.quiet(id);
		expect(JSON.stringify((await next.messages(id)).at(-1))).toContain("Well done.");
	});
});

describe("the graph", () => {
	const limits = { graph: 1, context: 150_000 };
	/** The graph worker names the message that each idea comes from. */
	const findings: Scripted = (context) => {
		const messageId = /TEACHER \[(msg_[^\]]+)\]/.exec(JSON.stringify(context))![1];
		return [
			call("submit_findings", {
				propositions: [
					{ id: "p1", name: "Tidal pull", statement: "The Moon pulls the sea.", messageId },
					{ id: "p2", name: "Two bulges", statement: "The sea has two bulges.", messageId },
				],
				chains: [{ premises: ["p1"], conclusion: "p2" }],
			}),
		];
	};

	it("gets the ideas of a lesson, and the next probe can read them", async () => {
		const a = app(
			[[say("The Moon pulls the sea.")], findings, [call("submit_review", { links: [] })]],
			{ limits },
		);
		const id = await a.create();
		// A new lesson has no graph update yet.
		expect(parseGraphCosts(await a.read("/api/graph/costs")).runs).toEqual([]);
		await a.send(id, text());
		await a.quiet(id);
		expect(toolsOf(a.contexts[0])).toContain("list_propositions");

		const graph = parseGraphSnapshot(await a.read("/api/graph"));
		expect(graph.propositions.map((n) => n.name)).toEqual(["Tidal pull", "Two bulges"]);
		expect(graph.chains).toHaveLength(1);
		expect(graph.sessions).toEqual({ [id]: "The tides" });
		expect(Object.keys(graph.positions ?? {})).not.toHaveLength(0);
		expect(await a.read("/api/graph/sources")).toMatchObject({
			sources: [{ id, kind: "chat", label: "The tides" }],
		});
		expect(parseGraphCosts(await a.read("/api/graph/costs")).runs).toHaveLength(1);
	});

	it("keeps the lesson when the update fails, and updates after the next turn", async () => {
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		const a = app(
			[
				[say("The Moon pulls the sea.")],
				{ error: "ChatGPT plan usage limit reached." },
				[say("The sea has two bulges.")],
				findings,
				[call("submit_review", { links: [] })],
			],
			{ limits },
		);
		const id = await a.create();
		await a.send(id, text());
		await a.quiet(id);
		expect(error).toHaveBeenCalled();
		expect((await a.messages(id)).at(-1)).toMatchObject({ stopReason: "stop" });
		expect(parseGraphSnapshot(await a.read("/api/graph")).propositions).toEqual([]);

		await a.send(id, text("Go on"));
		await a.quiet(id);
		expect(parseGraphSnapshot(await a.read("/api/graph")).propositions).toHaveLength(2);
	});

	it("refuses a graph from a newer app, and lessons go on", async () => {
		jest.spyOn(console, "warn").mockImplementation(() => {});
		jest.spyOn(store.graph, "readNodes").mockImplementation(() => {
			throw new Error("newer format");
		});
		const a = app([[say("Hello.")]]);
		expect((await a.fetch("/api/graph")).status).toBe(500);
		const id = await a.create();
		await a.send(id, text());
		await a.quiet(id);
		expect((await a.messages(id)).at(-1)).toMatchObject({ stopReason: "stop" });
	});
});

describe("a long lesson", () => {
	const limits = { graph: 1_000_000, context: 20_000 };
	/** About 25,000 tokens. The newest 20,000 always stay. */
	const LONG = "The sea moves. ".repeat(6_700);
	const summaries = (messages: LhMessage[]) =>
		messages.filter((m) => m.role === "custom" && m.customType === "compaction");

	async function longLesson(replies: Scripted[]) {
		const a = app([[say("Hello.")], [say("Hello.")], ...replies], { limits });
		const id = await a.create();
		for (let i = 0; i < 2; i++) {
			await a.send(id, text(LONG));
			await a.quiet(id);
		}
		return { a, id };
	}

	it("gets a summary, and the model reads the summary", async () => {
		const { a, id } = await longLesson([[say("SUMMARY: the sea moves.")], [say("Go on.")]]);
		await a.send(id, text(LONG));
		await a.quiet(id);
		expect(summaries(await a.messages(id))).toHaveLength(1);
		const last = JSON.stringify(a.contexts.at(-1));
		expect(last).toContain("SUMMARY: the sea moves.");
		expect(last.length).toBeLessThan(LONG.length * 2.6); // two long messages, not three
	});

	it("goes on with the full text when the summary fails", async () => {
		jest.spyOn(console, "error").mockImplementation(() => {});
		const failed = { error: "ChatGPT plan usage limit reached." };
		const { a, id } = await longLesson([failed, [say("Go on.")]]);
		await a.send(id, text(LONG));
		await a.quiet(id);
		const messages = await a.messages(id);
		expect(summaries(messages)).toHaveLength(0);
		expect(JSON.stringify(messages.at(-1))).toContain("Go on.");
	});
});
