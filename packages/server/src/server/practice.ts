/**
 * The practice service of slice L1 (docs/practice/PLAN.md 4.2 and 4.5,
 * ADR 0003): the `completed` events at the end of a turn, the one-time
 * backfill for old lessons, the steps of one lesson for the strength ring
 * and the due steps of all lessons (slice L3). It takes its stores as arguments; it imports no adapter.
 *
 * Each function is one synchronous read-check-append section with no
 * await, so two calls in one process cannot write the same event twice.
 */
import type { ChatRecord } from "@orbitutor/core/contracts";
import type { ChatStore, PracticeReviewStore } from "@orbitutor/core/ports";
import { replayLedger, type PracticeEvent } from "@orbitutor/core/practice-ledger";
import { countedEvents, isCopyId, ownPracticeLines } from "@orbitutor/core/sync/index";
import { dueLessonIds, dueStepViews, type DueLesson, type PracticeDueResponse } from "@orbitutor/core/practice-due";
import { lessonStepViews, type PracticeStepsResponse } from "@orbitutor/core/practice-steps";
import { markOf } from "../store/record-sync.ts";

/** What the practice needs to know of the versions of a lesson (ADR 0005,
 *  section 6). The default is for an app with one version of each lesson. */
export interface PracticeFamilies {
	/** Gives the records of a lesson: the first version and its copies. */
	lessonFinder(): (family: string) => string[];
	/** True when the lesson or the session is in the Trash, or was deleted here. */
	isDeletedHere(id: string): boolean;
}
const ONE_VERSION: PracticeFamilies = { lessonFinder: () => (family) => [family], isDeletedHere: () => false };

/** Without the results from another device whose lesson or session is deleted here. */
export function countedHere(events: readonly PracticeEvent[], { isDeletedHere }: Pick<PracticeFamilies, "isDeletedHere">): PracticeEvent[] {
	const known = new Map<string, boolean>();
	return countedEvents(events, (id) => {
		if (!known.has(id)) known.set(id, isDeletedHere(id));
		return known.get(id) ? { versions: [] } : undefined;
	});
}

/** The lines of one lesson or one practice session that the ledger does not
 *  hold yet: the work of the learner on this computer (`ownPracticeLines`).
 *  The results of another device come with its mark (`addPracticeLines`), and
 *  they go away with "Remove device". All versions of a lesson are one lesson. */
function ownLines(events: readonly PracticeEvent[], record: ChatRecord, chatStore: Pick<ChatStore, "getLesson">, now: number): PracticeEvent[] {
	const familyIdOf = (id: string) => (isCopyId(id) ? chatStore.getLesson(id)?.conflictOf ?? id : id);
	const { kind, tree, practiceSource, messages } = record;
	return ownPracticeLines(events, { id: record.conflictOf ?? record.id, versions: [{ kind, tree, practiceSource, messages, ...markOf(record) }] }, { now, familyIdOf });
}

/**
 * Write the events of a lesson or a practice session that the ledger does not
 * hold yet: `completed` for each step that the lesson moved past, and `review`
 * for each step with a grade. A step of a session gets a new line only when its
 * grade goes down (the replay keeps the lowest grade at the time of the first
 * line). Idempotent: the end of each turn calls it with the whole transcript.
 * Returns the number of new events.
 */
export function recordOwnPractice(store: PracticeReviewStore, chatStore: Pick<ChatStore, "getLesson">, record: ChatRecord, now: number = Date.now()): number {
	if (ownLines([], record, chatStore, now).length === 0) return 0;
	const missing = ownLines(store.readEvents(), record, chatStore, now);
	store.appendEvents(missing);
	return missing.length;
}

/**
 * The one-time backfill (ADR 0003): the `completed` events of every lesson
 * that existed before slice L1, then a `backfill` marker. A lesson that
 * cannot be read is logged and skipped; the end of its next turn writes its
 * events. Returns the number of new `completed` events (0 after the first
 * run).
 */
export function ensurePracticeBackfill(store: PracticeReviewStore, chatStore: ChatStore, now: number = Date.now()): number {
	const events = store.readEvents();
	if (events.some((e) => e.type === "backfill")) return 0;
	const added: PracticeEvent[] = [];
	for (const summary of chatStore.listChats()) {
		if (summary.kind === "practice") continue;
		try {
			const record = chatStore.getChat(summary.id);
			if (record) added.push(...ownLines([...events, ...added], record, chatStore, now));
		} catch (error) {
			console.error(`[practice] backfill skipped chat ${summary.id}:`, error);
		}
	}
	store.appendEvents([...added, { type: "backfill", version: 1, at: new Date(now).toISOString() }]);
	return added.length;
}

/**
 * The ledger's events for a route. Runs the one-time backfill first when the
 * ledger has no backfill marker; else this is one ledger read. When the
 * backfill cannot be written, it logs the error and gives the ledger as it
 * is (the next read tries the backfill again). Throws when the ledger cannot
 * be read.
 */
function readLedger(store: PracticeReviewStore, chatStore: ChatStore, now: number, families: PracticeFamilies): PracticeEvent[] {
	const events = store.readEvents();
	if (events.some((e) => e.type === "backfill")) return countedHere(events, families);
	try {
		ensurePracticeBackfill(store, chatStore, now);
	} catch (error) {
		console.error("[practice] backfill not written:", error);
	}
	return countedHere(store.readEvents(), families);
}

/**
 * The body of `GET /api/practice/steps?lesson=<chatId>`, or null when the
 * lesson does not exist. Throws when the ledger cannot be read.
 */
export function lessonPracticeSteps(
	store: PracticeReviewStore,
	chatStore: ChatStore,
	lessonChatId: string,
	now: number = Date.now(),
	families: PracticeFamilies = ONE_VERSION,
): PracticeStepsResponse | null {
	const record = chatStore.getChat(lessonChatId);
	if (!record) return null;
	const states = replayLedger(readLedger(store, chatStore, now, families));
	return { lessonChatId, steps: lessonStepViews(record.conflictOf ?? lessonChatId, record.tree, states, now) };
}

/**
 * The body of `GET /api/practice/due`: the due steps of all lessons from one
 * ledger read. It asks only for the lessons that have a step in the due
 * window, and the store keeps each lesson until it changes (ADR 0003: never
 * every chat on each request). A deleted lesson has no record, so its steps
 * leave the list. A lesson that cannot be read, or that has a plan with a bad
 * shape, is logged and skipped. Throws when the ledger cannot be read.
 */
export function duePracticeSteps(store: PracticeReviewStore, chatStore: ChatStore, now: number = Date.now(), families: PracticeFamilies = ONE_VERSION): PracticeDueResponse {
	const states = replayLedger(readLedger(store, chatStore, now, families));
	const lessons: DueLesson[] = [];
	const recordsOf = families.lessonFinder();
	for (const id of dueLessonIds(states, now).flatMap(recordsOf)) {
		try {
			const lesson = chatStore.getLesson(id);
			if (!lesson) continue;
			dueStepViews(states, [lesson], now); // a plan with a bad shape throws here
			lessons.push(lesson);
		} catch (error) {
			console.error(`[practice] due list skipped lesson ${id}:`, error);
		}
	}
	return { steps: dueStepViews(states, lessons, now) };
}
