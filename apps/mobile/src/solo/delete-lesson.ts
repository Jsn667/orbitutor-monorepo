/**
 * The learner deletes a lesson of this phone (ADR 0005, section 4). It goes to
 * the Trash. A lesson that is busy stays: its reply, its assistant or its graph
 * update could write to it after the delete. The versions of a lesson can change
 * their record ids after a delete, so a busy copy also stops it.
 */
import { abortExtraction, compactionInFlight, extractionStatuses } from "lh-solo-engine";
import type { ChatDeleteMode } from "@orbitutor/core/graph-deletion";

import { emit } from "@/lib/shared";
import type { LocalStore } from "@/store/local-store";
import { isDiskFull } from "@/store/sql";

import type { LessonTurns } from "./lesson-turns";
import { lessonRefusal } from "./phone-folders";
import { SoloRefusal } from "./solo-refusal";

/** How long the delete waits for the end of a graph update or a summary. */
const WAIT_MS = 10_000;
const POLL_MS = 50;

type Stores = Pick<LocalStore, "chats" | "db" | "jobs" | "sync">;

/** The records of a lesson: the one that the learner selected, and its copies. */
function versionsOf({ sync }: Stores, id: string): string[] {
	const familyOf = sync.families.familyIds();
	const records = [...sync.families.folders().keys()];
	return [id, ...records.filter((other) => other !== id && familyOf(other) === familyOf(id))];
}

function mustBeQuiet(store: Stores, turns: LessonTurns, id: string): void {
	for (const version of versionsOf(store, id)) {
		const replies = turns.busy(version);
		if (!replies && !store.jobs.listJobs(version).some((job) => job.status === "running")) continue;
		if (version !== id) throw new SoloRefusal("copyBusy");
		// "Stop" shows only for a reply that runs, so the text for a reply that waits has no "stop it".
		if (replies) throw new SoloRefusal(turns.running(version) ? "replyRuns" : "graphRuns");
		throw new SoloRefusal("assistantRuns");
	}
}

/** Stops the graph updates of the lesson, and waits for their end and for the end of a summary. */
async function endUpdates(store: Stores, id: string, waitMs: number): Promise<void> {
	const end = Date.now() + waitMs;
	for (;;) {
		const versions = new Set(versionsOf(store, id));
		const updates = extractionStatuses().filter(({ chatId }) => versions.has(chatId));
		if (updates.length === 0 && ![...versions].some(compactionInFlight)) return;
		for (const { chatId } of updates) abortExtraction(chatId);
		if (Date.now() >= end) throw new SoloRefusal("graphRuns");
		await new Promise((done) => setTimeout(done, POLL_MS));
	}
}

export async function deleteLesson(
	store: Stores,
	turns: LessonTurns,
	id: string,
	mode: ChatDeleteMode,
	waitMs = WAIT_MS,
): Promise<void> {
	if (!store.chats.isPhoneLesson(id)) throw new SoloRefusal("lessonGone");
	mustBeQuiet(store, turns, id);
	await endUpdates(store, id, waitMs);
	// The learner could send a message during the wait. After this check, nothing waits.
	mustBeQuiet(store, turns, id);
	const versions = versionsOf(store, id);
	try {
		if (!store.chats.deleteChat(id, mode)) throw new SoloRefusal("lessonGone");
	} catch (error) {
		const refusal = lessonRefusal(error);
		if (refusal instanceof SoloRefusal) throw refusal;
		throw new SoloRefusal(isDiskFull(error) ? "full" : "notDeleted", error);
	}
	turns.forget(versions);
	emit("chats-changed", {});
	emit("sources-changed", {});
	emit("activity-changed", {});
}
