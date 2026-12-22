/**
 * The welcome back card (slice L5, docs/practice/PLAN.md 4.8): the rules for
 * when it shows and what it holds. No model call: the data is the plan, the
 * step statuses and the message timestamps.
 *
 * Pure: no `node:` import, no clock and no storage (the callers give "now",
 * the learner's time zone and the stored close).
 */
import { planRunsLh, type PlanNode, type PlanTree } from "./contracts/plan.ts";
import type { LhMessage } from "./native-messages.ts";
import { messageAnchorParts, type StepChatTarget } from "./step-chat-target.ts";
import { localDayOf, resolveTimeZone } from "./study-summary.ts";
import type { LhViewMessage } from "./view.ts";

/** The card shows when the last message is this many local calendar days old. */
export const WELCOME_BACK_GAP_DAYS = 2;
/** The most steps in one warm-up. */
export const WARM_UP_MAX_STEPS = 3;
/** The most problems in one warm-up. */
export const WARM_UP_MAX_PROBLEMS = 3;
/** The text when a link of the card cannot scroll the chat. */
export const MESSAGE_SCROLL_FAILED = "The chat could not go to this message. Try again.";

export interface WelcomeBack {
	/** Epoch ms of the lesson's last message. A close stores this value. */
	lastAt: number;
	/** Local calendar days since the last message. */
	days: number;
	/** The current step; null with no plan or before the first step. */
	current: PlanNode | null;
	/** The next step; null with no plan or after the last step. */
	next: PlanNode | null;
	/** The steps of the warm-up in lesson order, the current step last. */
	warmUpStepIds: string[];
}

const DAY_MS = 86_400_000;
/** The largest time that a JavaScript date can hold. */
const MAX_DATE_MS = 8.64e15;

/** The time of the last learner or tutor message that has a usable time. The last
 *  one counts, not the largest time: one message from a wrong clock must
 *  not hide the card for good. */
export function lastMessageAt(messages: readonly LhMessage[]): number | null {
	for (let i = messages.length - 1; i >= 0; i--) {
		const { role, timestamp } = messages[i]! as { role: string; timestamp?: unknown };
		if ((role === "user" || role === "assistant") && typeof timestamp === "number" && Math.abs(timestamp) <= MAX_DATE_MS) return timestamp;
	}
	return null;
}

/** Local calendar days from `lastAt` to `now`. Calendar days, not blocks of
 *  24 hours: "2 days ago" means the same as for the learner, and a change to
 *  or from summer time does not move the limit. An unknown zone reads as UTC. */
export function daysSince(lastAt: number, now: number, timeZone: string): number {
	const zone = resolveTimeZone(timeZone).timeZone;
	return localDayOf(now, zone) - localDayOf(lastAt, zone);
}

/** The next step: a step that the lesson did not reach. First a ready step
 *  after the current one, then any ready step, then any step, in plan order.
 *  A step is ready when the lesson reached all its prerequisites. */
export function nextStep(tree: PlanTree, reached: ReadonlySet<string>, currentId: string | null): PlanNode | null {
	const open = tree.nodes.filter((node) => !reached.has(node.id));
	const ready = open.filter((node) => tree.edges.every((edge) => edge.to !== node.id || reached.has(edge.from)));
	const after = ready.find((node) => tree.edges.some((edge) => edge.from === currentId && edge.to === node.id));
	return after ?? ready[0] ?? open[0] ?? null;
}

/** The last different steps of the lesson, at most WARM_UP_MAX_STEPS, in
 *  lesson order. */
export function warmUpSteps(visits: readonly string[]): string[] {
	const latestFirst = [...new Set([...visits].reverse())];
	return latestFirst.slice(0, WARM_UP_MAX_STEPS).reverse();
}

/** Where the "Last message" link goes: the last message that the transcript
 *  can show (messageAnchorParts, slice L4). Null when there is none. */
export function lastChatTarget(messages: readonly LhMessage[], view: readonly LhViewMessage[]): StepChatTarget | null {
	const anchors = messageAnchorParts(view);
	const last = messages.filter((message) => anchors.has(message.id)).at(-1);
	return last ? { kind: "first", messageId: last.id } : null;
}

/**
 * The card of a lesson, or null when it does not show: no message, a gap
 * under WELCOME_BACK_GAP_DAYS (also a last message in the future, from a
 * wrong clock), or a card that the learner closed after this last message.
 * `closedAt` is the `lastAt` of the closed card.
 */
export function welcomeBack(input: {
	tree: PlanTree | null | undefined;
	messages: readonly LhMessage[];
	now: number;
	timeZone: string;
	closedAt: number | null;
}): WelcomeBack | null {
	const { tree, messages, now, timeZone, closedAt } = input;
	const lastAt = lastMessageAt(messages);
	if (lastAt === null || (closedAt !== null && closedAt >= lastAt)) return null;
	// Under 24 hours is never a gap. The time zone work below is slow, and this
	// function runs on each update of a reply that streams.
	if (now - lastAt < DAY_MS) return null;
	const days = daysSince(lastAt, now, timeZone);
	// A local day past the end of the date range is NaN: it gives no card.
	if (!(days >= WELCOME_BACK_GAP_DAYS)) return null;
	const visits = tree ? planRunsLh(tree, messages).map((run) => run.nodeId) : [];
	const currentId = visits.at(-1) ?? null;
	return {
		lastAt,
		days,
		current: tree?.nodes.find((node) => node.id === currentId) ?? null,
		next: tree ? nextStep(tree, new Set(visits), currentId) : null,
		warmUpStepIds: warmUpSteps(visits),
	};
}
