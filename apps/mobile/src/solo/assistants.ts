/**
 * The assistants of the lessons on this phone (issue 12 F1): research, demos
 * and figures. The desktop's own runner does the work. The rules for the
 * result are those of the desktop (packages/server/src/server/jobs.ts):
 * - The result is saved with the job before the lesson gets it.
 * - A running turn takes it between two messages. With no turn, one new turn
 *   takes all the results that wait.
 * - No turn starts while a question is open, after a dismissal, or after a
 *   reply that failed or that the learner stopped. The learner's next turn
 *   takes the results then.
 *
 * assistant-work.ts does the work of the jobs, with the limits of the phone.
 */
import {
	buildAbortSteer,
	buildSubagentSteer,
	endsInDismissal,
	endsInFailedTurn,
	endsInQuestionRecovery,
	hasUnresolvedQuestion,
	steerDelivered,
	type ChatRecord,
	type JobRecord,
	type LhMessage,
} from "@/lib/shared";
import type { LocalStore } from "@/store/local-store";

import { createAssistantWork, type AssistantWorkOptions } from "./assistant-work";

/** The desktop's wait: a learner who just answered starts a turn first. */
const GRACE_MS = 750;

export interface AssistantsOptions extends AssistantWorkOptions {
	graceMs?: number;
}

/** What the assistants need from the turns. */
interface Lesson {
	running(chatId: string): boolean;
	/** The record. A reply that stopped with an earlier app run is a failed reply in it. */
	record(chatId: string): ChatRecord | null;
	/** Gives a message to the turn that runs now. */
	steer(chatId: string, message: LhMessage): void;
	/** Starts a turn with these messages. */
	run(chatId: string, steers: LhMessage[]): Promise<void>;
}

const steerOf = (job: JobRecord) =>
	job.delivery?.kind === "abort"
		? buildAbortSteer(job)
		: buildSubagentSteer(job, job.result as Parameters<typeof buildSubagentSteer>[1]);

/** The learner stopped the last reply. */
const endsInStop = (messages: LhMessage[]) =>
	messages.findLast((m) => m.role === "assistant")?.stopReason === "aborted";

export type Assistants = ReturnType<typeof createAssistants>;

export function createAssistants(
	store: Pick<LocalStore, "chats" | "jobs">,
	options: AssistantsOptions,
	lesson: Lesson,
) {
	const { chats, jobs } = store;
	const { graceMs = GRACE_MS } = options;
	/** The results that the running turn of a session already has. */
	const handed = new Map<string, Set<string>>();
	const wakes = new Map<string, ReturnType<typeof setTimeout>>();
	let away = false;
	const work = createAssistantWork(store, options, wake);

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
		const messages = lesson.record(chatId)?.messages;
		if (
			!messages ||
			hasUnresolvedQuestion(messages) ||
			endsInDismissal(messages) ||
			endsInQuestionRecovery(messages) ||
			endsInFailedTurn(messages) ||
			endsInStop(messages)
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
		spawn: (job: JobRecord, input: unknown) => work.start(job.id, input),
		/** The learner ends an assistant. */
		abort: work.abort,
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
			work.pause();
		},
		/** The app opens or comes back: the jobs with no end start again. */
		resume() {
			away = false;
			work.resume();
			for (const job of jobs.openJobs()) {
				if (chats.originOf(job.chatId) !== "local") continue;
				if (job.status === "running") work.restart(job.id);
				else wake(job.chatId);
			}
		},
	};
}
