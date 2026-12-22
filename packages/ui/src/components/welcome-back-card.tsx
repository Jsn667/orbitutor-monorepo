"use client";

/**
 * The welcome back card (slice L5, docs/practice/PLAN.md 4.8), for the
 * desktop and the web app. It sits over the transcript, not in it: a lesson
 * opens at its end, so a card in the transcript would be out of view. The
 * rules are in @orbitutor/core/welcome-back; the card makes no model call.
 *
 * The browser keeps the close, one key for each lesson. When the storage
 * fails, the close holds until the lesson opens again.
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { StickToBottomContext } from "use-stick-to-bottom";
import { XIcon } from "lucide-react";
import {
	MESSAGE_SCROLL_FAILED,
	STEP_NEAREST_MESSAGE,
	WARM_UP_MAX_PROBLEMS,
	lastChatTarget,
	stepChatTarget,
	welcomeBack,
	type LhMessage,
	type LhViewMessage,
	type PlanTree,
	type StepChatTarget,
	type WelcomeBack,
} from "@orbitutor/core";
import { useStepPractice } from "#ui/components/plan-practice.tsx";
import { revealMessage } from "#ui/components/session-navigation.tsx";

const keyFor = (chatId: string) => `lh.welcomeBack.${chatId}`;

/** The `lastAt` of the closed card; null when none is stored. */
export function readClosed(chatId: string): number | null {
	try {
		const value = Number.parseInt(globalThis.localStorage.getItem(keyFor(chatId)) ?? "", 10);
		return Number.isFinite(value) ? value : null;
	} catch {
		return null;
	}
}

function storeClosed(chatId: string, lastAt: number): void {
	try {
		globalThis.localStorage.setItem(keyFor(chatId), String(lastAt));
	} catch {
		// The card stays closed in this view (the state below).
	}
}

interface Opening {
	chatId: string;
	now: number;
	closedAt: number | null;
}

/** When the learner opened this lesson, or came back to its window: the
 *  desktop window can stay open for days. Null on the server and before the
 *  first effect, because the server does not know the learner's day. */
function useOpening(chatId: string): [Opening | null, (lastAt: number) => void] {
	const [opening, setOpening] = useState<Opening | null>(null);
	useEffect(() => {
		const open = () => {
			if (document.visibilityState === "hidden") return;
			setOpening((known) => ({ chatId, now: Date.now(), closedAt: Math.max(readClosed(chatId) ?? 0, known?.chatId === chatId ? (known.closedAt ?? 0) : 0) || null }));
		};
		open();
		document.addEventListener("visibilitychange", open);
		window.addEventListener("focus", open);
		return () => {
			document.removeEventListener("visibilitychange", open);
			window.removeEventListener("focus", open);
		};
	}, [chatId]);
	const close = (lastAt: number) => {
		storeClosed(chatId, lastAt);
		setOpening({ chatId, now: Date.now(), closedAt: lastAt });
	};
	return [opening?.chatId === chatId ? opening : null, close];
}

interface Lesson {
	chatId: string;
	tree: PlanTree | null;
	nativeMessages: readonly LhMessage[];
	/** The messages as the transcript draws them. */
	messages: readonly LhViewMessage[];
	transcript: HTMLElement | null;
	scrollRef: RefObject<StickToBottomContext | null>;
}

export function WelcomeBackCard(props: Lesson & { /** False in a practice session. */ lesson: boolean }) {
	const { chatId, lesson, tree, nativeMessages } = props;
	const [opening, close] = useOpening(chatId);
	const card = useMemo(
		() =>
			opening && lesson
				? welcomeBack({ tree, messages: nativeMessages, now: opening.now, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, closedAt: opening.closedAt })
				: null,
		[opening, lesson, tree, nativeMessages],
	);
	if (!card) return null;
	return <CardBody key={chatId} {...props} card={card} onClose={() => close(card.lastAt)} />;
}

/** The two links. A line says when the transcript shows the nearest message,
 *  or when it could not scroll. */
function ChatLinks({ card, tree, nativeMessages, messages, transcript, scrollRef }: Lesson & { card: WelcomeBack }) {
	const [notice, setNotice] = useState<string | null>(null);
	const step = tree && card.current ? stepChatTarget(tree, nativeMessages, messages, card.current.id) : null;
	const last = lastChatTarget(nativeMessages, messages);
	const show = (target: StepChatTarget) => {
		const shown = revealMessage(target.messageId, transcript, scrollRef.current);
		setNotice(!shown ? MESSAGE_SCROLL_FAILED : target.kind === "nearest" ? STEP_NEAREST_MESSAGE : null);
	};
	const link = "text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring";
	return (
		<>
			{step ? <button type="button" onClick={() => show(step)} data-testid="welcome-back-step-link" className={link}>Start of this step</button> : null}
			{last ? <button type="button" onClick={() => show(last)} data-testid="welcome-back-last-link" className={link}>Last message</button> : null}
			{notice ? <p role="status" className="w-full text-xs text-muted-foreground" data-testid="welcome-back-notice">{notice}</p> : null}
		</>
	);
}

/** The reader is at the end within this distance: the end of the scroll
 *  library is 1 px off, and a scroll position can have a fraction. */
const AT_END_PX = 4;
/** After the library's own handler of the scroll event (a timer of 1 ms after
 *  the next frame). */
const SETTLED_MS = 50;

/** The card changes the height of the transcript's view, and the scroll
 *  library follows only its content. Thus:
 *  - The card takes space: go to the end again, or the last lines go out of
 *    view. Not when the reader scrolled up.
 *  - The card gives space back, or closes: the browser moves the scroll position
 *    back, and the library reads that as a scroll up. It would not follow the
 *    next reply, so tell it again that the reader is at the end. */
function useKeepEnd(scrollRef: Lesson["scrollRef"]): RefObject<HTMLElement | null> {
	const card = useRef<HTMLElement>(null);
	useEffect(() => {
		const box = card.current!;
		let height = 0;
		let timer: number | undefined;
		const keep = (grown: number, follows: boolean) => {
			const scroll = scrollRef.current;
			const view = scroll?.scrollRef.current;
			if (!scroll || !view) return;
			const toEnd = view.scrollHeight - view.clientHeight - view.scrollTop - grown;
			if (follows || toEnd <= AT_END_PX) void scroll.scrollToBottom("instant");
		};
		const settle = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(() => keep(0, false), SETTLED_MS);
		};
		const observer = new ResizeObserver(() => {
			const change = box.offsetHeight - height;
			height = box.offsetHeight;
			keep(Math.max(0, change), scrollRef.current?.state.isAtBottom ?? false);
			if (change < 0) settle();
		});
		observer.observe(box);
		return () => {
			observer.disconnect();
			settle();
		};
	}, [scrollRef]);
	return card;
}

/** A short window (the smallest desktop window is 600 px high) needs its room
 *  for an open question: the step lines take one row there, with no summary. */
const SHORT_LINE = "[@media(max-height:700px)]:truncate";

function CardBody({ card, onClose, ...lesson }: Lesson & { card: WelcomeBack; onClose: () => void }) {
	const practice = useStepPractice(lesson.chatId, lesson.tree);
	const { current, next } = card;
	const box = useKeepEnd(lesson.scrollRef);
	return (
		<section ref={box} aria-label="Welcome back" data-testid="welcome-back" className="lh-transcript-column mx-auto w-full shrink-0 px-6 pt-2">
			<div className="rounded-xl border bg-card p-4 text-sm shadow-sm [@media(max-height:700px)]:p-3">
				<div className="flex items-start gap-2">
					<h2 className="flex-1 font-medium">
						Welcome back <span className="font-normal text-muted-foreground" data-testid="welcome-back-days">· You were last here {card.days} days ago</span>
					</h2>
					<button type="button" aria-label="Close the welcome back card" onClick={onClose} data-testid="welcome-back-close" className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground">
						<XIcon className="size-4" />
					</button>
				</div>
				{current ? (
					<p className={`mt-1 ${SHORT_LINE}`} title={current.title} data-testid="welcome-back-current">
						<span className="text-muted-foreground">Your last step: </span>{current.title}
						{current.summary ? <span className="mt-0.5 block text-muted-foreground [@media(max-height:700px)]:hidden">{current.summary}</span> : null}
					</p>
				) : null}
				{next ? <p className={`mt-1 ${SHORT_LINE}`} title={next.title} data-testid="welcome-back-next"><span className="text-muted-foreground">Next: </span>{next.title}</p> : null}
				<div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 [@media(max-height:700px)]:mt-2 [@media(max-height:700px)]:gap-y-1">
					{card.warmUpStepIds.length > 0 ? (
						<button
							type="button"
							onClick={() => practice.start(card.warmUpStepIds, WARM_UP_MAX_PROBLEMS)}
							disabled={practice.busy}
							data-testid="welcome-back-warm-up"
							className="rounded-lg bg-primary px-3 py-1.5 font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
						>
							{practice.busy ? "Starting…" : "Warm me up"}
						</button>
					) : null}
					<ChatLinks card={card} {...lesson} />
				</div>
				{practice.error ? <p role="alert" className="mt-2 text-xs text-destructive" data-testid="welcome-back-error">{practice.error}</p> : null}
			</div>
			{practice.setup}
		</section>
	);
}
