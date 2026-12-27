/**
 * The assistants of the lessons on this phone (issue 12 F1): research, demos
 * and figures. The desktop's own runner does the work. The rules for the
 * result are those of the desktop (packages/server/src/server/jobs.ts):
 * - The result is saved with the job before the lesson gets it.
 * - A running turn takes it between two messages. With no turn, one new turn
 *   takes all the results that wait.
 * - No turn starts while a question is open, after a dismissal, or after a
 *   failed reply. The learner's next turn takes the results then.
 *
 * The phone adds one rule: iOS stops the app in the background. A failure
 * from that time is not a result, so the assistant starts again.
 */
import { createJobRunner, fireJobAbort, type PiEngine } from "lh-solo-engine";

import {
	buildAbortSteer,
	buildSubagentSteer,
	endsInDismissal,
	endsInFailedTurn,
	endsInQuestionRecovery,
	hasUnresolvedQuestion,
	steerDelivered,
	type JobRecord,
	type JobStore,
	type LhMessage,
	type ModelSlotName,
	type SearchProvider,
} from "@/lib/shared";
import { describeError } from "@/lib/user-error";
import type { LocalStore } from "@/store/local-store";

import { SoloRefusal } from "./solo-refusal";

/** The desktop's wait: a learner who just answered starts a turn first. */
const GRACE_MS = 750;

export interface AssistantsOptions {
	/** The model of a slot. Throws a SoloRefusal. */
	openEngine(slot: ModelSlotName): Promise<PiEngine>;
	/** The search engine, or null when it has no key. */
	search(): Promise<SearchProvider | null>;
	graceMs?: number;
}

/** What the assistants need from the turns. */
interface Lesson {
	running(chatId: string): boolean;
	/** Gives a message to the turn that runs now. */
	steer(chatId: string, message: LhMessage): void;
	/** Starts a turn with these messages. */
	run(chatId: string, steers: LhMessage[]): Promise<void>;
}

const steerOf = (job: JobRecord) =>
	job.delivery?.kind === "abort"
		? buildAbortSteer(job)
		: buildSubagentSteer(job, job.result as Parameters<typeof buildSubagentSteer>[1]);

export type Assistants = ReturnType<typeof createAssistants>;

export function createAssistants(
	store: Pick<LocalStore, "chats" | "jobs">,
	{ openEngine, search, graceMs = GRACE_MS }: AssistantsOptions,
	lesson: Lesson,
) {
	const { chats, jobs } = store;
	/** The jobs that work in this app run. */
	const working = new Set<string>();
	/** The jobs that worked while the app was in the background. */
	const interrupted = new Set<string>();
	/** The results that the running turn of a session already has. */
	const handed = new Map<string, Set<string>>();
	const wakes = new Map<string, ReturnType<typeof setTimeout>>();
	let away = false;

	/** The job store of the runner, with the phone's two rules. */
	const runnerJobs: JobStore = {
		...jobs,
		updateJob(id, patch) {
			const job = jobs.getJob(id);
			if (!job) return null;
			if (chats.originOf(job.chatId) === null) {
				// The session is deleted: stop, and drop the result.
				fireJobAbort(id);
				jobs.deleteJobsForChat(job.chatId);
				return null;
			}
			const failed = patch.status === "error" || patch.error !== undefined;
			return failed && interrupted.has(id) ? job : jobs.updateJob(id, patch);
		},
	};

	/** The model of a job, or the text that refuses the job. */
	async function open(kind: JobRecord["kind"]): Promise<{ engine?: PiEngine; error?: string }> {
		try {
			return { engine: await openEngine(kind === "visual" ? "vision" : "cheap") };
		} catch (error) {
			const code = error instanceof SoloRefusal ? error.code : null;
			const setup = ["noModel", "keyMissing", "modelGone", "signIn"].includes(code ?? "");
			return setup ? {} : { error: describeError(error) };
		}
	}

	async function work(id: string, input?: unknown): Promise<void> {
		const job = jobs.getJob(id);
		if (!job || working.has(id)) return;
		working.add(id);
		if (away) interrupted.add(id);
		try {
			const { engine, error } = await open(job.kind);
			const provider = job.kind === "research" ? await search() : null;
			await createJobRunner({
				chatStore: chats,
				jobStore: runnerJobs,
				deliver: async () => wake(job.chatId),
				// The runner refuses a job with a model and a text, and one with no model.
				engineFor: () => (error ? ({ model: { provider: "" } } as PiEngine) : engine),
				providerKeyMissing: () => (error ? { error } : null),
				searchProvider: () => provider,
			}).runJob(id, input);
		} catch (error) {
			// The store did not save the end of the job. It starts again with the app.
			console.warn("lesson: an assistant stopped", error);
		} finally {
			working.delete(id);
		}
		const again = interrupted.delete(id) && jobs.getJob(id)?.status === "running";
		if (again && !away) void work(id);
	}

	/** The results that the lesson does not have yet. */
	function waiting(chatId: string, messages: LhMessage[]): LhMessage[] {
		return jobs
			.listJobs(chatId)
			.reverse()
			.filter((job) => job.delivery?.status === "pending")
			.flatMap((job) => {
				const steer = steerOf(job);
				if (!steerDelivered(messages, steer.id)) return [steer];
				jobs.updateJob(job.id, { delivery: { ...job.delivery!, status: "delivered" } });
				return [];
			});
	}

	/** Gives the results that wait to the running turn. */
	function hand(chatId: string) {
		const record = chats.getChat(chatId);
		if (!record) return;
		const has = handed.get(chatId) ?? new Set();
		handed.set(chatId, has);
		for (const steer of waiting(chatId, record.messages)) {
			if (has.has(steer.id)) continue;
			has.add(steer.id);
			lesson.steer(chatId, steer);
		}
	}

	async function startTurn(chatId: string) {
		wakes.delete(chatId);
		if (away) return;
		if (lesson.running(chatId)) return hand(chatId);
		const messages = chats.getChat(chatId)?.messages;
		if (
			!messages ||
			hasUnresolvedQuestion(messages) ||
			endsInDismissal(messages) ||
			endsInQuestionRecovery(messages) ||
			endsInFailedTurn(messages)
		)
			return;
		const steers = waiting(chatId, messages);
		if (steers.length > 0) await lesson.run(chatId, steers);
	}

	/** Gives the results that wait to the lesson, now or in a new turn. */
	function wake(chatId: string) {
		if (lesson.running(chatId)) return hand(chatId);
		if (wakes.has(chatId)) return;
		const start = () =>
			// The result stays saved, and the next turn takes it.
			startTurn(chatId).catch((error: unknown) =>
				console.warn("lesson: the turn with a result did not start", error),
			);
		wakes.set(
			chatId,
			setTimeout(() => void start(), graceMs),
		);
	}

	return {
		/** The tools of the teacher start a job with this. */
		spawn: (job: JobRecord, input: unknown) => void work(job.id, input),
		/** A turn starts: it takes the results that wait. */
		turnStarted: hand,
		/** A turn ended. After a stop or a failure, the results wait for the learner. */
		turnEnded(chatId: string, goOn: boolean) {
			handed.delete(chatId);
			const record = chats.getChat(chatId);
			if (record && waiting(chatId, record.messages).length > 0 && goOn) wake(chatId);
		},
		/** The app goes to the background. */
		pause() {
			away = true;
			for (const id of working) interrupted.add(id);
		},
		/** The app opens or comes back: the jobs with no end start again. */
		resume() {
			away = false;
			for (const job of jobs.openJobs()) {
				if (chats.originOf(job.chatId) !== "local") continue;
				if (job.status === "running") void work(job.id);
				else wake(job.chatId);
			}
		},
	};
}
