/**
 * The study summary of slice L6 (docs/practice/PLAN.md 4.9) from the chat
 * store: the streak, the month calendar and the counts. The fold itself is
 * pure core (core/study-summary.ts). The stores are the active ones, so the
 * web app reads only the signed-in user's chats.
 *
 * The activities of each chat are kept in a per-user cache (registryState)
 * with the chat's `updatedAt` and message count. A summary reads the full
 * record again only for a chat that changed, so a refresh on window focus
 * stays cheap.
 *
 * "Steps complete" comes from the review ledger of slice L1, through its
 * store and the core replay (no second ledger). When the ledger cannot be
 * read, the summary leaves that count out and keeps the rest.
 */
import {
	studyActivitiesOf,
	studySummaryOfActivities,
	type ChatActivities,
	type StudySummary,
} from "@orbitutor/core/study-summary";
import { replayLedger } from "@orbitutor/core/practice-ledger";
import { registryState } from "../agent/registry-scope.ts";
import { countedHere, ensurePracticeBackfill } from "./practice.ts";
import { stores } from "./stores.ts";

interface CachedChat extends ChatActivities {
	version: string;
}

const cache = () => registryState("__lhStudyActivities", () => new Map<string, CachedChat>());

function activitiesOf(id: string, version: string, map: Map<string, CachedChat>): ChatActivities | null {
	const hit = map.get(id);
	if (hit?.version === version) return hit;
	const record = stores.chatStore.getChat(id);
	if (!record) return null;
	let entry: CachedChat;
	try {
		entry = { version, kind: record.kind, activities: studyActivitiesOf(record) };
	} catch (error) {
		// Kept with no activities, so the log line comes once for each version of the chat.
		console.error(`[study summary] skipped chat ${id}: its messages cannot be read`, error);
		entry = { version, kind: record.kind, activities: [] };
	}
	map.set(id, entry);
	return entry;
}

/** The first completion time of each step of the lessons that still exist,
 *  or null when the ledger cannot be read. Runs the one-time backfill of L1
 *  first, so old lessons count; a backfill that cannot be written is logged. */
function stepCompletionTimes(lessonIds: ReadonlySet<string>, now: number): number[] | null {
	try {
		ensurePracticeBackfill(stores.practiceReviewStore, stores.chatStore, now);
	} catch (error) {
		console.error("[study summary] the practice backfill did not run:", error);
	}
	try {
		const times: number[] = [];
		for (const step of replayLedger(countedHere(stores.practiceReviewStore.readEvents(), stores.syncStore)).values()) {
			if (step.completedAt !== null && lessonIds.has(step.lessonChatId)) times.push(step.completedAt);
		}
		return times;
	} catch (error) {
		console.error("[study summary] steps complete left out: the practice data could not be read", error);
		return null;
	}
}

/** The summary in `timeZone` (an IANA name; missing or not valid gives UTC with a flag). */
export function studySummaryFor(timeZone: string | null, now: number = Date.now()): StudySummary {
	const map = cache();
	const seen = new Set<string>();
	const lessonIds = new Set<string>();
	const chats: ChatActivities[] = [];
	for (const { id, kind, updatedAt, messageCount } of stores.chatStore.listChats()) {
		seen.add(id);
		if (kind !== "practice") lessonIds.add(stores.syncStore.familyIdOf(id));
		const entry = activitiesOf(id, `${updatedAt}#${messageCount}`, map);
		if (entry) chats.push(entry);
	}
	// A deleted chat leaves the cache.
	for (const id of map.keys()) if (!seen.has(id)) map.delete(id);
	return studySummaryOfActivities(chats, { now, timeZone, stepCompletions: stepCompletionTimes(lessonIds, now) });
}
