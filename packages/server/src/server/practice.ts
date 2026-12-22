/**
 * The practice service of slice L1 (docs/practice/PLAN.md 4.2 and 4.5,
 * ADR 0003): the `completed` events at the end of a turn, the one-time
 * backfill for old lessons, and the steps of one lesson for the strength
 * ring. It takes its stores as arguments; it imports no adapter.
 *
 * Each function is one synchronous read-check-append section with no
 * await, so two calls in one process cannot write the same event twice.
 */
import type { PlanTree } from "@orbitutor/core/contracts";
import type { LhMessage } from "@orbitutor/core/native-messages";
import type { ChatStore, PracticeReviewStore } from "@orbitutor/core/ports";
import { replayLedger, stepCompletions, type CompletedEvent, type PracticeEvent } from "@orbitutor/core/practice-ledger";
import { lessonStepViews, type PracticeStepsResponse } from "@orbitutor/core/practice-steps";

/** The new `completed` events of one lesson: its completions that the
 *  ledger does not hold yet. */
function missingCompletions(
	events: readonly PracticeEvent[],
	lessonChatId: string,
	tree: PlanTree,
	messages: readonly LhMessage[],
	now: number,
): CompletedEvent[] {
	const completions = stepCompletions(tree, messages);
	if (completions.length === 0) return [];
	const known = new Set(events.filter((e) => e.type === "completed" && e.lessonChatId === lessonChatId).map((e) => (e as CompletedEvent).stepId));
	return completions
		.filter((c) => !known.has(c.stepId))
		.map((c) => ({ type: "completed", lessonChatId, stepId: c.stepId, at: new Date(c.at ?? now).toISOString() }));
}

/**
 * Write a `completed` event for each step that the lesson moved past and
 * the ledger does not hold yet. Idempotent: the end of each turn calls it
 * with the whole transcript. Returns the number of new events.
 */
export function recordStepCompletions(
	store: PracticeReviewStore,
	lessonChatId: string,
	tree: PlanTree,
	messages: readonly LhMessage[],
	now: number = Date.now(),
): number {
	if (stepCompletions(tree, messages).length === 0) return 0;
	const missing = missingCompletions(store.readEvents(), lessonChatId, tree, messages, now);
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
	const added: CompletedEvent[] = [];
	for (const summary of chatStore.listChats()) {
		if (summary.kind === "practice") continue;
		try {
			const record = chatStore.getChat(summary.id);
			if (!record?.tree) continue;
			added.push(...missingCompletions(events, record.id, record.tree, record.messages, now));
		} catch (error) {
			console.error(`[practice] backfill skipped chat ${summary.id}:`, error);
		}
	}
	store.appendEvents([...added, { type: "backfill", version: 1, at: new Date(now).toISOString() }]);
	return added.length;
}

/**
 * The body of `GET /api/practice/steps?lesson=<chatId>`, or null when the
 * lesson does not exist. Runs the one-time backfill first. When the
 * backfill cannot be written, it logs the error and answers from the
 * ledger as it is (the next read tries the backfill again). Throws when the
 * ledger cannot be read.
 */
export function lessonPracticeSteps(
	store: PracticeReviewStore,
	chatStore: ChatStore,
	lessonChatId: string,
	now: number = Date.now(),
): PracticeStepsResponse | null {
	const record = chatStore.getChat(lessonChatId);
	if (!record) return null;
	try {
		ensurePracticeBackfill(store, chatStore, now);
	} catch (error) {
		console.error("[practice] backfill not written:", error);
	}
	const states = replayLedger(store.readEvents());
	return { lessonChatId, steps: lessonStepViews(lessonChatId, record.tree, states, now) };
}
