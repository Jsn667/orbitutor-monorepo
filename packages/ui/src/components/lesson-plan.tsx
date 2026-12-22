"use client";

/**
 * The plan view of an open lesson: the popup, and "Show in chat" from its
 * step card (slice L4, docs/practice/PLAN.md 4.7). Show in chat closes the
 * popup, scrolls the transcript to the step and highlights the message. A
 * short notice says when the transcript shows the nearest message, or when
 * it could not scroll.
 */
import { useEffect, useState, type RefObject } from "react";
import { XIcon } from "lucide-react";
import { STEP_NEAREST_MESSAGE, STEP_SCROLL_FAILED, type LhMessage, type LhViewMessage, type StepChatTarget } from "@orbitutor/core";
import { PlanPopup } from "#ui/components/plan-block.tsx";
import { revealMessage, type SessionScrollContext } from "#ui/components/session-navigation.tsx";

const NOTICE_MS = 8_000;
/** The space over the nearest message: the notice shows there. */
const NOTICE_SPACE = 96;

export function LessonPlan({
	open,
	messages,
	nativeMessages,
	chatId,
	transcript,
	scrollRef,
	onClose,
}: {
	open: boolean;
	messages: readonly LhViewMessage[];
	nativeMessages: readonly LhMessage[];
	chatId: string;
	transcript: HTMLElement | null;
	scrollRef: RefObject<SessionScrollContext | null>;
	onClose: () => void;
}) {
	const [notice, setNotice] = useState<{ chatId: string; text: string } | null>(null);
	useEffect(() => {
		if (!notice) return;
		const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
		return () => window.clearTimeout(timer);
	}, [notice]);
	const show = (target: StepChatTarget) => {
		onClose();
		const shown = revealMessage(target.messageId, transcript, scrollRef.current, target.kind === "nearest" ? NOTICE_SPACE : undefined);
		const text = !shown ? STEP_SCROLL_FAILED : target.kind === "nearest" ? STEP_NEAREST_MESSAGE : null;
		setNotice(text === null ? null : { chatId, text });
	};
	if (open) return <PlanPopup messages={messages} chatId={chatId} chat={{ messages, nativeMessages, show }} onClose={onClose} />;
	if (notice?.chatId !== chatId) return null;
	return (
		<div className="pointer-events-none absolute inset-x-0 top-3 z-20 flex justify-center px-4">
			<div role="status" data-testid="show-in-chat-notice" className="pointer-events-auto flex max-w-md items-start gap-2 rounded-lg border bg-card px-3 py-2 text-xs shadow-lg">
				<span>{notice.text}</span>
				<button type="button" aria-label="Close the notice" onClick={() => setNotice(null)} className="rounded-md p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground">
					<XIcon className="size-3.5" />
				</button>
			</div>
		</div>
	);
}
