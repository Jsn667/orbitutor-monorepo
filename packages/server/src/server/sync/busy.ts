/**
 * The lessons that a sync must not change now (ADR 0005, section 1). A work item
 * writes to its lesson at the end, by the record id. A merge can give this id to
 * another version, and it can add a message with the id of a waiting result.
 */
import { extractionStatuses } from "../../agent/subagents/extraction.ts";
import { compactionInFlight } from "../compaction.ts";
import { state as wakeState } from "../jobs.ts";
import { sideChats } from "../side-chat.ts";
import { stores } from "../stores.ts";
import { isTurnRunning } from "../turn-liveness.ts";

/** A job that runs, and a finished one whose result is not in the lesson yet. */
const hasOpenJob = (chatId: string): boolean => stores.jobStore.listJobs(chatId).some((job) => job.status === "running" || job.delivery?.status === "pending");

/** A result, a notice or a message of the learner waits for the lesson. */
const hasWaitingMessage = (chatId: string): boolean => [wakeState().queues, wakeState().userSteers].some((waiting) => (waiting.get(chatId)?.length ?? 0) > 0);

export function isLessonBusy(recordIds: readonly string[]): boolean {
	const runs = new Set(extractionStatuses().map((run) => run.chatId));
	const isBusy = (id: string) => isTurnRunning(id) || runs.has(id) || compactionInFlight(id) || hasWaitingMessage(id) || sideChats.isAnswering(id) || hasOpenJob(id);
	return stores.syncStore.readJobsOnce(() => recordIds.some(isBusy));
}
