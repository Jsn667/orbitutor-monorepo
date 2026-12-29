/** The lessons of this phone with scripted replies: the routes, the turns and a real store. */
import type { PiEngine } from "lh-solo-engine";

import type { LhMessage, PlanTree } from "@/lib/shared";
import { createLessonTurns, type LessonTurnsDeps } from "@/solo/lesson-turns";
import { createLocalFetch } from "@/solo/local-fetch";

import { say, scriptedEngine, type Scripted } from "./scripted-engine";
import type { TestStore } from "./sync-records";

export function soloApp(
	store: TestStore,
	replies: Scripted[] = [],
	deps: Partial<LessonTurnsDeps> = {},
) {
	const script = scriptedEngine(replies);
	const turns = createLessonTurns({
		store,
		openEngine: async (): Promise<PiEngine> => script.engine,
		updateFlushMs: 1,
		...deps,
	});
	const fetch = createLocalFetch(store, turns);
	const request = async (method: string, path: string, body?: unknown) => {
		const res = await fetch(path, {
			method,
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	};
	return {
		...script,
		turns,
		fetch,
		request,
		read: async <T = Record<string, unknown>>(path: string) =>
			(await request("GET", path)).body as T,
		post: (path: string, body: unknown) => request("POST", path, body),
		remove: (id: string, mode?: string) =>
			request("DELETE", `/api/chats/${id}${mode ? `?mode=${mode}` : ""}`),
		send: (chatId: string, input: unknown) => request("POST", "/api/chat", { chatId, input }),
		messages: async (id: string) =>
			(await request("GET", `/api/chats/${id}`)).body.messages as LhMessage[],
		async settled(id: string) {
			for (let i = 0, idle = 0; i < 1000 && idle < 5; i++) {
				await new Promise((r) => setTimeout(r, 2));
				idle = turns.busy(id) ? 0 : idle + 1;
			}
			expect(turns.busy(id)).toBe(false);
		},
	};
}

/** A long lesson whose summary runs until `answer`. `replies` come after the summary. */
export async function summaryApp(store: TestStore, replies: Scripted[] = []) {
	let answer!: (blocks: ReturnType<typeof say>[]) => void;
	const slow: Scripted = new Promise((done) => (answer = done));
	const script = scriptedEngine([[say("One.")], [say("Two.")], slow, ...replies]);
	let requests = 0;
	// The model says that the lesson is long, so the summary starts after the reply.
	const engine = {
		...script.engine,
		streamFn: (...request: Parameters<typeof script.engine.streamFn>) => {
			const stream = script.engine.streamFn(...request) as {
				result(): Promise<{ usage: { input: number; totalTokens: number } }>;
			};
			if (++requests <= 2)
				void stream.result().then(({ usage }) => (usage.input = usage.totalTokens = 60_000));
			return stream;
		},
	};
	const limits = { graph: 1_000_000, context: 20_000 };
	const app = soloApp(store, [], { limits, openEngine: async () => engine });
	const { id } = store.chats.createChat("Long");
	for (const _ of [1, 2]) {
		await app.send(id, { type: "text", text: "The sea moves. ".repeat(6_700) });
		await app.settled(id);
	}
	expect(await app.read(`/api/chats/${id}`)).toMatchObject({ compacting: true });
	return { a: { ...app, contexts: script.contexts }, id, answer };
}

export const TREE = {
	version: 1,
	nodes: [
		{ id: "a", title: "Alpha" },
		{ id: "b", title: "Beta" },
		{ id: "c", title: "Gamma" },
	],
	edges: [
		{ from: "a", to: "b" },
		{ from: "b", to: "c" },
	],
} as unknown as PlanTree;

const usage = {
	input: 1,
	output: 1,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 2,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
/** A reply of the teacher: a check on a step, or only a text. */
export const teacher = (id: string, at: number, stepId?: string): LhMessage[] => {
	const reply = {
		...{ id, role: "assistant", timestamp: at, usage },
		...{ api: "openai-responses", provider: "chatgpt", model: "gpt-5.5" },
		content: [{ type: "text", text: `Text of ${id}` }] as object[],
		stopReason: "stop",
	};
	if (!stepId) return [reply] as unknown as LhMessage[];
	const name = "quiz";
	reply.stopReason = "toolUse";
	reply.content.push({
		...{ type: "toolCall", id: `call_${id}`, name },
		arguments: {
			question: "Why?",
			options: [
				{ label: "One", value: "a" },
				{ label: "Two", value: "b" },
			],
			explanation: "Because.",
			correctAnswer: "a",
			type: "check",
			nodeId: stepId,
		},
	});
	return [
		reply,
		{
			...{ id: `${id}_answer`, role: "toolResult", toolCallId: `call_${id}`, toolName: name },
			content: [{ type: "text", text: "Right." }],
			isError: false,
			timestamp: at + 1,
		},
	] as unknown as LhMessage[];
};
export const learner = (id: string, at: number, content = `Text of ${id}`): LhMessage =>
	({ id, role: "user", content, timestamp: at }) as unknown as LhMessage;

/** A lesson that moved past the step "a" at `at`, and that is now at the step "b". */
export const taught = (at: number): LhMessage[] => [
	learner("u1", at - 2000),
	...teacher("t1", at - 1000, "a"),
	...teacher("t2", at, "b"),
	...teacher("t3", at + 10),
];
