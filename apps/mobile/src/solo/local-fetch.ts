/**
 * The desktop's routes, answered on this phone (issue 12). The screens and the
 * shared SessionModel use this fetch in place of the Mac fetch, so they are
 * the same in both modes. Only the routes that the screens use are here.
 */
import {
	abortExtraction,
	compactionInFlight,
	extractionStatuses,
	graphCostSummary,
	graphSnapshot,
	modelCatalog,
} from "lh-solo-engine";

import {
	ChatInputError,
	emit,
	parseChatInput,
	parseDismissInput,
	parseUserSteerInput,
	sessionCost,
	setSteerUiInverted,
	subscribe,
	titleFromPrompt,
	type ChatRecord,
} from "@/lib/shared";
import type { LocalStore } from "@/store/local-store";
import { cutName } from "@orbitutor/core/lesson-name";
import { studySummary } from "@orbitutor/core/study-summary";

import { SoloRefusal, TurnRunningError, type LessonTurns } from "./lesson-turns";

/** React Native's Response cannot have a stream as its body. */
class LocalResponse {
	readonly ok: boolean;
	readonly headers = new Headers();
	constructor(
		readonly status: number,
		readonly body: ReadableStream<Uint8Array>,
	) {
		this.ok = status >= 200 && status < 300;
	}
	async text(): Promise<string> {
		const reader = this.body.getReader();
		const decoder = new TextDecoder();
		let text = "";
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return text + decoder.decode();
			text += decoder.decode(value, { stream: true });
		}
	}
	async json(): Promise<unknown> {
		return JSON.parse(await this.text());
	}
}

function textStream(text: string): ReadableStream<Uint8Array> {
	return new ReadableStream({
		start(c) {
			c.enqueue(new TextEncoder().encode(text));
			c.close();
		},
	});
}

const json = (body: unknown, status = 200) =>
	new LocalResponse(status, textStream(JSON.stringify(body)));
const error = (text: string, status: number) => json({ error: text }, status);

/** Ends the stream's view when the caller aborts its request, as a real fetch does. */
function until(signal: AbortSignal | null | undefined, stream: ReadableStream<Uint8Array>) {
	if (!signal) return stream;
	const reader = stream.getReader();
	return new ReadableStream<Uint8Array>({
		start(c) {
			const stop = () => {
				void reader.cancel().catch(() => {});
				c.error(new DOMException("The request was aborted.", "AbortError"));
			};
			if (signal.aborted) stop();
			else signal.addEventListener("abort", stop, { once: true });
		},
		async pull(c) {
			const { done, value } = await reader.read();
			if (signal.aborted) return;
			if (done) c.close();
			else c.enqueue(value);
		},
		cancel: () => reader.cancel(),
	});
}

/** The app's event bus as the desktop's `GET /api/events` stream. */
function eventStream(): ReadableStream<Uint8Array> {
	let stop = () => {};
	let ping: ReturnType<typeof setInterval>;
	return new ReadableStream({
		start(c) {
			const send = (text: string) => c.enqueue(new TextEncoder().encode(text));
			stop = subscribe(({ type, ...payload }) =>
				send(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`),
			);
			// The app's events channel ends a stream that is silent for 60 s.
			ping = setInterval(() => send(": ping\n\n"), 25_000);
		},
		cancel() {
			clearInterval(ping);
			stop();
		},
	});
}

export function createLocalFetch(
	store: Pick<LocalStore, "chats" | "graph" | "jobs" | "settings" | "sync">,
	turns: LessonTurns,
	dictationToken?: () => Promise<{ status: number; body: object }>,
): typeof globalThis.fetch {
	const { chats, graph } = store;
	const mine = chats.isPhoneLesson;
	const myChats = () => chats.listChats().filter((c) => mine(c.id));

	/** Without the ideas of the deleted lessons, and without the redundant arguments. */
	function shownGraph(): typeof graph {
		const view = store.sync.graph.view();
		if (!view) return graph;
		return { ...graph, readNodes: () => view.nodes, readChains: () => view.chains };
	}

	/** The graph reads of the desktop. Folders come with a later slice. */
	const GRAPH: Record<string, () => unknown> = {
		"/api/graph": () => graphSnapshot({ chatStore: chats, graphStore: shownGraph() }),
		"/api/graph/sources": () => ({
			organization: { version: 1, folders: [], placements: {} },
			sources: myChats().map((c) => ({
				id: c.id,
				kind: "chat",
				chatKind: c.kind,
				label: c.title,
				createdAt: c.createdAt,
			})),
		}),
		// The learner's plan pays, so no run has a price.
		"/api/graph/costs": () =>
			graphCostSummary(
				{
					// A lesson with no graph update has no `extractions`.
					chats: myChats()
						.flatMap((c) => chats.getChat(c.id) ?? [])
						.filter((c) => c.extractions?.length),
					sources: [],
				},
				() => null,
			),
		"/api/graph/status": () => ({
			runs: extractionStatuses().map(({ chatId, part, phase, startedAt, usage }) => ({
				id: part ? `${chatId}#${part.i}` : chatId,
				chatId,
				title: (chats.getChat(chatId)?.title ?? "") + (part ? ` · ${part.i}/${part.n}` : ""),
				phase,
				startedAt,
				usage,
			})),
		}),
	};

	function recordBody(record: ChatRecord) {
		const { imageSnapshots: _images, ...rest } = record;
		return {
			...rest,
			pricing: sessionCost(record, () => null),
			turnInFlight: turns.running(record.id),
			turnError: turns.failure(record.id),
			compacting: compactionInFlight(record.id),
		};
	}

	function create(body: Record<string, unknown>) {
		const title = typeof body.title === "string" ? body.title : "";
		const chat = chats.createChat(
			titleFromPrompt(title || "Untitled session"),
			body.kind === "practice" ? "practice" : undefined,
		);
		emit("chats-changed", {});
		return json({ id: chat.id, title: chat.title });
	}

	async function session(
		id: string,
		action: string,
		method: string,
		query: URLSearchParams,
		body: Record<string, unknown>,
		signal?: AbortSignal | null,
	) {
		const record = mine(id) ? turns.get(id) : null;
		if (!record) return error("Not found", 404);
		switch (`${method} ${action}`) {
			case "GET ":
				return query.get("view") === "stats"
					? json({ turns: record.turns, pricing: sessionCost(record, () => null) })
					: json(recordBody(record));
			case "PUT ": {
				const title = typeof body.title === "string" ? cutName(body.title.trim()) : "";
				if (!title) return error("title must be a non-empty string", 400);
				const renamed = chats.renameChat(id, title);
				emit("chats-changed", {});
				return json({ title: renamed.title });
			}
			case "GET stream": {
				const events = turns.events(id);
				if (events) return new LocalResponse(200, until(signal, events));
				const errorText = turns.failure(id);
				const notice = errorText ? `data: ${JSON.stringify({ type: "error", errorText })}\n\n` : "";
				return new LocalResponse(
					200,
					textStream(`${notice}data: {"type":"turn-settled"}\n\ndata: [DONE]\n\n`),
				);
			}
			case "POST steer": {
				const input = parseUserSteerInput(body.input);
				return turns.steer(id, input.text, input.id)
					? json({ ok: true })
					: error("no live turn to steer", 409);
			}
			case "POST artifact-ui": {
				const { messageId, inverted } = (body.input ?? {}) as Record<string, unknown>;
				if (typeof messageId !== "string" || typeof inverted !== "boolean")
					return error("The switch is not valid.", 400);
				chats.saveMessages(id, setSteerUiInverted(record.messages, messageId, inverted));
				return json({ ok: true });
			}
			case "POST dismiss":
				return turns.dismiss(id, parseDismissInput(body.input))
					? json({ ok: true, parked: true }, 202)
					: json({ ok: true });
			default:
				throw new SoloRefusal("notYet");
		}
	}

	function studyDays(timeZone: string | null) {
		try {
			const lessons = myChats().flatMap((c) => chats.studyChat(c.id) ?? []);
			return json(studySummary(lessons, { now: Date.now(), timeZone }));
		} catch (e) {
			console.warn("lesson: the study days cannot be read", e);
			throw new SoloRefusal("study");
		}
	}

	async function route(url: URL, init: RequestInit) {
		const method = (init.method ?? "GET").toUpperCase();
		const body = (typeof init.body === "string" ? JSON.parse(init.body) : {}) as Record<
			string,
			unknown
		>;
		const path = url.pathname;
		if (method === "GET" && path in GRAPH) return json(GRAPH[path]!());
		const found = /^\/api\/chats\/([A-Za-z0-9_-]+)(?:\/([a-z-]+))?$/.exec(path);
		if (found)
			return session(found[1]!, found[2] ?? "", method, url.searchParams, body, init.signal);
		switch (`${method} ${path}`) {
			case "GET /api/jobs": {
				const id = url.searchParams.get("chatId") ?? "";
				return json({
					jobs: mine(id) ? store.jobs.listJobs(id) : [],
					turnInFlight: turns.running(id),
				});
			}
			case "GET /api/events":
				return new LocalResponse(200, until(init.signal, eventStream()));
			case "GET /api/settings":
				return json({ settings: store.settings.readSettings() });
			case "GET /api/study/summary":
				return studyDays(url.searchParams.get("tz"));
			case "GET /api/stt/token": {
				const grant = await dictationToken?.();
				return json(grant?.body ?? {}, grant?.status ?? 502);
			}
			case "GET /api/models":
				return json({ models: modelCatalog() });
			case "GET /api/chats":
				return json({
					chats: myChats().map((c) => ({
						...c,
						busy: turns.running(c.id),
						compacting: compactionInFlight(c.id),
					})),
				});
			case "POST /api/chats":
				return create(body);
			case "POST /api/chat": {
				const id = typeof body.chatId === "string" ? body.chatId : "";
				if (!mine(id)) return error("Unknown chat", 404);
				await turns.run(id, parseChatInput(body.input));
				return json({ ok: true });
			}
			case "POST /api/activity/abort":
				if (body.kind === "extraction")
					return json({ ok: true, found: abortExtraction(String(body.id)) });
				if (body.kind === "job") {
					const outcome = turns.assistants.abort(String(body.id));
					if (outcome === "aborted") return json({ ok: true });
					return error(outcome, outcome === "not_found" ? 404 : 409);
				}
				return typeof body.id === "string" && turns.abort(body.id)
					? json({ ok: true })
					: error("not_running", 409);
			default:
				throw new SoloRefusal("notYet");
		}
	}

	return (async (input: RequestInfo | URL, init: RequestInit = {}) => {
		try {
			return await route(new URL(String(input), "http://phone"), init);
		} catch (e) {
			if (e instanceof ChatInputError) return error(e.message, 400);
			if (e instanceof TurnRunningError)
				return error("A turn is already running for this session", 409);
			if (e instanceof SoloRefusal) return error(e.message, 503);
			console.warn("lesson: the request failed", e);
			return error("The phone could not answer the request.", 500);
		}
	}) as unknown as typeof globalThis.fetch;
}
