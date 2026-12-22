/**
 * "Show in chat" (slice L4, docs/practice/PLAN.md 4.7): the message where
 * the lesson opens for a plan step. The step span comes from
 * practice-source.ts (slice L2).
 *
 * Pure: no `node:` import, no clock.
 */
import type { PlanTree } from "./contracts/plan.ts";
import type { LhMessage } from "./native-messages.ts";
import { stepSpan } from "./practice-source.ts";
import { firstSourceTextParts, messageAnchorId, textPartMessageId } from "./session-navigation.ts";
import type { LhViewMessage, LhViewPart } from "./view.ts";

/** The step card's texts, the same in the three apps. */
export const SHOW_IN_CHAT = "Show in chat";
export const STEP_NOT_IN_CHAT = "The chat history has no message about this step yet.";
export const STEP_NEAREST_MESSAGE = "The first message of this step is not in the chat history. This is the nearest message.";
export const STEP_SCROLL_FAILED = "The chat could not go to this step. Try again.";
export const STEP_LESSON_DELETED = "This lesson was deleted. Its chat cannot open.";

/** The part where each teacher message starts on screen, by native message
 *  id: its first text, or its first answered question when it has no text.
 *  An open question shows in the dock, so it is not an anchor. */
export function messageAnchorParts(view: readonly LhViewMessage[]): Map<string, LhViewPart> {
	const textIds = firstSourceTextParts(view);
	const anchors = new Map<string, LhViewPart>();
	for (const part of view.flatMap((message) => message.parts)) {
		// Only question parts have a content index (view.ts).
		const id = part.sourceContentIndex === undefined ? undefined : part.sourceMessageId;
		if (id && part.state === "output-available" && !textIds.has(id) && !anchors.has(id)) anchors.set(id, part);
	}
	const byPartId = new Map(view.flatMap((message) => message.parts).map((part) => [part.id, part]));
	for (const [id, partId] of textIds) anchors.set(id, byPartId.get(partId)!);
	return anchors;
}

/** The DOM anchor of a part that is its message's anchor; undefined for the
 *  other parts. */
export function partAnchorId(anchors: ReadonlyMap<string, LhViewPart>, part: LhViewPart): string | undefined {
	const id = textPartMessageId(part.id) ?? part.sourceMessageId;
	return id && anchors.get(id) === part ? messageAnchorId(id) : undefined;
}

/** Where "Show in chat" goes: the first message of the step span, or the
 *  nearest message that shows. */
export interface StepChatTarget {
	kind: "first" | "nearest";
	messageId: string;
}

/** Null when the step has no teach call, or when no message shows. A message
 *  of the span wins over a closer message of another step. */
export function stepChatTarget(
	tree: PlanTree,
	messages: readonly LhMessage[],
	view: readonly LhViewMessage[],
	stepId: string,
): StepChatTarget | null {
	const span = stepSpan(tree, messages, stepId);
	if (!span) return null;
	const anchors = messageAnchorParts(view);
	const outside = (index: number) => (index >= span.start && index < span.end ? 0 : 1);
	const distance = (index: number) => Math.abs(index - span.start);
	const shown = messages.flatMap((message, index) => (anchors.has(message.id) ? [index] : []));
	// Later messages first: the sort is stable, so a tie takes the later one.
	const [best] = shown.reverse().sort((a, b) => outside(a) - outside(b) || distance(a) - distance(b));
	if (best === undefined) return null;
	return { kind: best === span.start ? "first" : "nearest", messageId: messages[best]!.id };
}
