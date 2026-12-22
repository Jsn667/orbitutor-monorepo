"use client";

/**
 * "Show in chat" on the step card (slice L4, docs/practice/PLAN.md 4.7): the
 * button, or the reason why the lesson cannot go to the step.
 */
import {
	SHOW_IN_CHAT,
	STEP_NOT_IN_CHAT,
	stepChatTarget,
	type LhMessage,
	type LhViewMessage,
	type PlanTree,
	type StepChatTarget,
} from "@orbitutor/core";

/** The open lesson's chat, as the step card needs it. */
export interface StepChat {
	/** The messages as the transcript draws them. */
	messages: readonly LhViewMessage[];
	nativeMessages: readonly LhMessage[];
	/** Close the plan view and go to the message. */
	show: (target: StepChatTarget) => void;
}

export function ShowInChat({ chat, tree, stepId, deleted }: { chat: StepChat; tree: PlanTree; stepId: string; deleted: boolean }) {
	// The card's error line says it (plan-strength.tsx).
	if (deleted) return null;
	const target = stepChatTarget(tree, chat.nativeMessages, chat.messages, stepId);
	if (!target) {
		return (
			<p className="mt-3 text-xs text-muted-foreground" data-testid="step-card-no-chat">
				{STEP_NOT_IN_CHAT}
			</p>
		);
	}
	return (
		<button
			type="button"
			onClick={() => chat.show(target)}
			data-testid="step-card-show-in-chat"
			className="mt-2 w-full rounded-lg border px-3 py-2 text-sm font-medium transition-colors hover:bg-accent"
		>
			{SHOW_IN_CHAT}
		</button>
	);
}
