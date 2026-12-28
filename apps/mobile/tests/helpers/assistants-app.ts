/** A lesson with assistants on this phone: the real store and runner, and scripted models. */
import { configureAssistants } from "lh-solo-engine";

import { buildProbeHandoffSteer, type JobRecord, type LhMessage } from "@/lib/shared";
import { createLessonTurns, type LessonTurnsDeps } from "@/solo/lesson-turns";
import { createLocalFetch } from "@/solo/local-fetch";

import { makeTestStore } from "./local-store";
import { call, say, scriptedEngine, type Scripted } from "./scripted-engine";

export const CLEAN = { consoleErrors: [], pageErrors: [], failedRequests: [], ok: true };
export const page = (url: string) => ({
	ok: true,
	status: 200,
	statusText: "",
	url,
	headers: { get: () => "text/html" },
	text: async () => `<html><body><article><h1>Tides</h1><p>${"The Moon pulls. ".repeat(40)}</p>`,
});
export const parts = {
	runDemo: jest.fn(async (_html: string) => ({ ...CLEAN })),
	renderSvg: jest.fn(async (_svg: string) => "AAAA"),
	readPage: jest.fn(async (url: string): Promise<unknown> => page(url)),
};
export const DEMO = { title: "Tides", brief: "Show the tides." };
export const FIGURE = { brief: "The Earth and the Moon." };
export const buildDemo = (html = "<p>x</p>"): Scripted[] => [
	[call("write_demo", { html })],
	[call("run_demo", {})],
	[say("A slider for the Moon.")],
];
export const drawFigure: () => Scripted[] = () => [
	[call("write_svg", { svg: "<svg></svg>" })],
	[call("render_svg", {})],
	[say("Two circles.")],
];

export let store: ReturnType<typeof makeTestStore>;
beforeEach(() => {
	store = makeTestStore();
	jest.clearAllMocks();
	parts.runDemo.mockImplementation(async () => ({ ...CLEAN }));
	parts.renderSvg.mockImplementation(async () => "AAAA");
	parts.readPage.mockImplementation(async (url) => page(url));
	configureAssistants(parts);
});
const open: { pause(): void }[] = [];
afterEach(() => {
	for (const assistants of open.splice(0)) assistants.pause();
	store.close();
});

type Assistants = NonNullable<LessonTurnsDeps["assistants"]>;
export function app(lesson: Scripted[], assistant: Scripted[], options: Partial<Assistants> = {}) {
	const teacher = scriptedEngine(lesson);
	const helper = scriptedEngine(assistant);
	const slots: string[] = [];
	const turns = createLessonTurns({
		store,
		openEngine: async () => teacher.engine,
		updateFlushMs: 1,
		assistants: {
			openEngine: async (slot) => {
				slots.push(slot);
				return helper.engine;
			},
			search: async () => null,
			graceMs: 5,
			limits: { nearMs: 20 },
			...options,
		},
	});
	open.push(turns.assistants);
	const fetch = createLocalFetch(store, turns);
	const post = (path: string, body: unknown) =>
		fetch(path, { method: "POST", body: JSON.stringify(body) });
	return {
		turns,
		teacher,
		helper,
		slots,
		fetch,
		send: (chatId: string, input: unknown) => post("/api/chat", { chatId, input }),
		post,
		messages: (id: string) => store.chats.getChat(id)!.messages,
		jobs: async (id: string) =>
			(await (await fetch(`/api/jobs?chatId=${id}`)).json()) as {
				jobs: JobRecord[];
				turnInFlight: boolean;
			},
	};
}
export const text = (content: string) => ({ type: "text", text: content });
/** A session whose teacher already teaches. */
export function lesson(): string {
	const { id } = store.chats.createChat("Tides");
	const done = call("probe_done", {});
	store.chats.saveMessages(id, [
		{ id: "m1", role: "user", content: "Tides", timestamp: 1 },
		{
			id: "m2",
			role: "assistant",
			content: [done],
			stopReason: "toolUse",
			api: "openai-responses",
			provider: "chatgpt",
			model: "gpt-5.5",
			usage: {},
			timestamp: 2,
		},
		{
			id: "m3",
			role: "toolResult",
			toolCallId: (done as { id: string }).id,
			toolName: "probe_done",
			content: [{ type: "text", text: "ok" }],
			isError: false,
			timestamp: 3,
		},
		buildProbeHandoffSteer(id),
		{
			id: "m5",
			role: "assistant",
			content: [{ type: "text", text: "Ready." }],
			stopReason: "stop",
			api: "openai-responses",
			provider: "chatgpt",
			model: "gpt-5.5",
			usage: {},
			timestamp: 5,
		},
	] as unknown as LhMessage[]);
	return id;
}
export const until = async (test: () => boolean, what = "the state did not come") => {
	for (let i = 0; i < 1000 && !test(); i++) await new Promise((r) => setTimeout(r, 2));
	if (!test()) throw new Error(what);
};
export const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
export const steers = (messages: LhMessage[]) =>
	messages.filter((m) => m.role === "custom" && m.customType === "subagent-steer") as unknown as {
		id: string;
		content: string;
		details: { kind: string; result: Record<string, unknown> };
	}[];
export const lastText = (messages: LhMessage[]) => JSON.stringify(messages.at(-1));
export const jobOf = (id: string) => store.jobs.listJobs(id)[0]!;
export function later() {
	let give!: (blocks: Exclude<Scripted, Promise<unknown>>) => void;
	const reply = new Promise((done) => (give = done as never)) as Scripted;
	return { reply, give };
}
