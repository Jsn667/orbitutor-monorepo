/**
 * The work of the assistants on this phone (issue 12 F1, D-031): one run of the
 * desktop's job runner for each job, with the limits of the phone.
 *
 * iOS stops the app in the background and cuts its connections. The cut can come
 * some seconds before or after the app knows that it left the screen. A lost
 * connection near that time is not a result, so the job starts again. Each other
 * failure is a result, and the number of new starts has a limit.
 */
import { createJobRunner, fireJobAbort, type PiEngine } from "lh-solo-engine";

import {
	savedProviderError,
	type JobRecord,
	type JobStore,
	type ModelSlotName,
	type SearchProvider,
} from "@/lib/shared";
import { describeError } from "@/lib/user-error";
import { isTrashId } from "@/store/family-store";
import type { LocalStore } from "@/store/local-store";

import { SoloRefusal } from "./solo-refusal";

/** The limits of the work. The desktop has none, because it has no small battery and no mobile data. */
export const WORK_LIMITS = {
	/** The longest time with no sign of work: no part of a reply and no step. */
	quietMs: 5 * 60_000,
	/** The most model requests in one run. */
	requests: 60,
	/** The most new starts of one job. */
	restarts: 3,
	/** How near to the background a lost connection counts as cut by iOS. */
	nearMs: 10_000,
};

/** The teacher reads these texts, and tells the learner in its own words. */
export const NO_ANSWER = "The model did not answer in time.";
export const TOO_MANY_REQUESTS = "The assistant did not finish after many model requests.";
export const TOO_MANY_STARTS =
	"The app closed or lost its connection too many times during the work.";

export interface AssistantWorkOptions {
	/** The model of a slot. Throws a SoloRefusal. */
	openEngine(slot: ModelSlotName): Promise<PiEngine>;
	/** The search engine, or null when it has no key. */
	search(): Promise<SearchProvider | null>;
	/** Why this phone cannot do a kind of work, or null. */
	refuse?(kind: JobRecord["kind"]): string | null;
	limits?: Partial<typeof WORK_LIMITS>;
}

interface Run {
	/** The tokens of the earlier runs of the job. */
	before: JobRecord["usage"];
	requests: number;
	timer?: ReturnType<typeof setTimeout>;
	/** The error of a lost connection. */
	lost?: string;
	/** Why the phone ended the run. */
	reason?: string;
	/** The run is over: its job takes nothing more from it than its tokens. */
	over: boolean;
	end(): void;
}

/** What this file reads of an event of a reply. */
interface StreamEvent {
	type: string;
	error?: { errorMessage?: string };
}

/** The errors of a connection that ended: each layer has its own fixed text. */
const LOST = new Set([savedProviderError("fetch failed"), savedProviderError("terminated")]);
const isLost = (error: string) =>
	LOST.has(error) ||
	/^ChatGPT (returned an incomplete response|request failed|request cancelled or connection closed)/.test(
		error,
	);

type Usage = NonNullable<JobRecord["usage"]>;
const TOKENS = [
	"inputTokens",
	"outputTokens",
	"cacheReadTokens",
	"cacheWriteTokens",
	"reasoningTokens",
] as const;
/** The tokens of the earlier runs and of this run. */
function addUsage(before: Usage | undefined, now: Usage): Usage {
	if (!before) return now;
	const sum = { ...now, steps: before.steps + now.steps };
	for (const name of TOKENS)
		if (before[name] !== undefined) sum[name] = before[name] + (now[name] ?? 0);
	if (before.calls && now.calls) sum.calls = [...before.calls, ...now.calls];
	else delete sum.calls;
	if (before.cacheWrite1hTokens !== undefined && now.cacheWrite1hTokens !== undefined)
		sum.cacheWrite1hTokens = before.cacheWrite1hTokens + now.cacheWrite1hTokens;
	else delete sum.cacheWrite1hTokens;
	return sum;
}

export function createAssistantWork(
	{ chats, jobs }: Pick<LocalStore, "chats" | "jobs">,
	options: AssistantWorkOptions,
	/** The job of a session has a result. */
	finished: (chatId: string) => void,
) {
	const limits = { ...WORK_LIMITS, ...options.limits };
	/** The jobs that work in this app run. */
	const runs = new Map<string, Run>();
	/** Waits for the app to leave the screen. */
	const leaving = new Set<() => void>();
	let away = false;
	let backAt = -Infinity;

	const running = (id: string) => jobs.getJob(id)?.status === "running";

	function stop(id: string, reason?: string) {
		const run = runs.get(id);
		if (!run || run.over) return;
		run.over = true;
		run.reason = reason;
		clearTimeout(run.timer);
		fireJobAbort(id);
		run.end();
	}
	/** The job gives a sign of work: the time starts again. No time runs in the background. */
	function alive(id: string) {
		const run = runs.get(id);
		if (!run || run.over) return;
		clearTimeout(run.timer);
		if (!away) run.timer = setTimeout(() => stop(id, NO_ANSWER), limits.quietMs);
	}

	/** The job store of the runner, with the phone's rules for one run. */
	function storeOf(run: Run | null): JobStore {
		return {
			...jobs,
			updateJob(id, patch) {
				const job = jobs.getJob(id);
				if (!job) return null;
				if (chats.originOf(job.chatId) === null) {
					// The session is deleted: stop, and drop the result. A restore from the
					// Trash needs its jobs.
					if (!isTrashId(job.chatId)) jobs.deleteJobsForChat(job.chatId);
					stop(id);
					return null;
				}
				if (!run) return jobs.updateJob(id, patch);
				if (patch.usage) patch = { ...patch, usage: addUsage(run.before, patch.usage) };
				if (run.over) return patch.usage ? jobs.updateJob(id, { usage: patch.usage }) : job;
				alive(id);
				const failed = patch.status === "error" || patch.error !== undefined;
				return failed && run.lost !== undefined ? job : jobs.updateJob(id, patch);
			},
		};
	}

	/** The same model. It counts the requests, and each part of a reply is a sign of work. */
	function watched(id: string, run: Run, engine: PiEngine): PiEngine {
		return {
			...engine,
			streamFn: (...request) => {
				if (++run.requests > limits.requests) {
					stop(id, TOO_MANY_REQUESTS);
					throw new Error(TOO_MANY_REQUESTS);
				}
				alive(id);
				run.lost = undefined;
				const stream = engine.streamFn(...request) as AsyncIterable<StreamEvent>;
				const events = stream[Symbol.asyncIterator].bind(stream);
				stream[Symbol.asyncIterator] = async function* () {
					for await (const event of { [Symbol.asyncIterator]: events }) {
						alive(id);
						const error = event.type === "error" ? event.error?.errorMessage : undefined;
						if (error && isLost(error)) run.lost = error;
						yield event;
					}
				};
				return stream;
			},
		};
	}

	/** The model of a job, or the text that refuses the job. */
	async function open(job: JobRecord, run: Run): Promise<{ engine?: PiEngine; error?: string }> {
		const error = options.refuse?.(job.kind);
		if (error) return { error };
		try {
			const engine = await options.openEngine(job.kind === "visual" ? "vision" : "cheap");
			return { engine: watched(job.id, run, engine) };
		} catch (e) {
			const code = e instanceof SoloRefusal ? e.code : null;
			if (["noModel", "keyMissing", "modelGone", "signIn"].includes(code ?? "")) return {};
			const text = describeError(e);
			if (code === "network") run.lost = text;
			return { error: text };
		}
	}

	/** The search engine. When its key cannot be read, research works with no search. */
	async function search(): Promise<SearchProvider | null> {
		try {
			return await options.search();
		} catch (error) {
			console.warn("lesson: the search engine did not open", error);
			return null;
		}
	}

	const runnerOf = (
		job: JobRecord,
		run: Run | null,
		{ engine, error }: { engine?: PiEngine; error?: string },
		provider: SearchProvider | null = null,
	) =>
		createJobRunner({
			chatStore: chats,
			jobStore: storeOf(run),
			deliver: async () => {
				if (!run?.over) finished(job.chatId);
			},
			// The runner refuses a job with a model and a text, and one with no model.
			engineFor: () => (error ? ({ model: { provider: "" } } as PiEngine) : engine),
			providerKeyMissing: () => (error ? { error } : null),
			searchProvider: () => provider,
		});

	async function attempt(job: JobRecord, run: Run, input: unknown) {
		const model = await open(job, run);
		const provider = job.kind === "research" && model.engine ? await search() : null;
		if (!run.over) await runnerOf(job, run, model, provider).runJob(job.id, input);
	}

	/** Ends a job with a failure. The teacher gets it as a result. */
	const fail = (job: JobRecord, error: string) => runnerOf(job, null, { error }).runJob(job.id);

	/** True when iOS cut the connection: the app is away, was away, or goes away now. */
	async function cutByAway(): Promise<boolean> {
		if (away || Date.now() - backAt < limits.nearMs) return true;
		return new Promise((done) => {
			const left = () => end(true);
			const timer = setTimeout(() => end(false), limits.nearMs);
			const end = (value: boolean) => {
				clearTimeout(timer);
				leaving.delete(left);
				done(value);
			};
			leaving.add(left);
		});
	}

	async function work(id: string, input?: unknown): Promise<void> {
		const job = jobs.getJob(id);
		if (!job || runs.has(id)) return;
		let end = () => {};
		const ended = new Promise<void>((done) => (end = done));
		const run: Run = { before: job.usage, requests: 0, over: false, end };
		runs.set(id, run);
		alive(id);
		let again = false;
		try {
			await Promise.race([attempt(job, run, input), ended]);
			if (run.reason !== undefined && running(id)) await fail(job, run.reason);
			clearTimeout(run.timer);
			if (run.lost !== undefined && running(id)) {
				again = await cutByAway();
				if (!again && running(id)) await fail(job, run.lost);
			}
		} catch (error) {
			// The store did not save the end of the job. It starts again with the app.
			console.warn("lesson: an assistant stopped", error);
		} finally {
			clearTimeout(run.timer);
			run.over = true;
			runs.delete(id);
		}
		if (again && !away) restart(id);
	}

	/** Starts a job again that has no end. */
	function restart(id: string) {
		const job = jobs.getJob(id);
		if (job?.status !== "running" || runs.has(id)) return;
		const restarts = (job.restarts ?? 0) + 1;
		const start = async () => {
			if (restarts > limits.restarts) return fail(job, TOO_MANY_STARTS);
			jobs.updateJob(id, { restarts });
			return work(id);
		};
		start().catch((error: unknown) =>
			console.warn("lesson: an assistant did not start again", error),
		);
	}

	return {
		start: (id: string, input: unknown) => void work(id, input),
		restart,
		/** The learner ends a job, with the desktop's rules (packages/server jobs.ts, abortJob). */
		abort(id: string): "aborted" | "not_found" | "not_running" {
			const job = jobs.getJob(id);
			if (!job) return "not_found";
			if (job.status !== "running" || job.result) return "not_running";
			jobs.updateJob(id, {
				status: "error",
				error: "Aborted by learner",
				activity: "aborted",
				delivery: { kind: "abort", status: "pending" },
			});
			stop(id);
			finished(job.chatId);
			return "aborted";
		},
		pause() {
			away = true;
			for (const run of runs.values()) clearTimeout(run.timer);
			for (const left of [...leaving]) left();
		},
		resume() {
			if (away) backAt = Date.now();
			away = false;
			for (const id of runs.keys()) alive(id);
		},
	};
}
