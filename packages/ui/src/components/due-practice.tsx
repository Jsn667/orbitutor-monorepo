"use client";

/**
 * The due list of spaced practice on the desktop and in the web app (slice
 * L3, docs/practice/PLAN.md 4.6): the "Due practice" section on the home
 * screen and the count in the sidebar. The web app has no home screen: its
 * section is on /chat/new. A click on a step makes its practice
 * and opens it; nothing is made before the click. With no due steps, neither
 * part shows.
 */
import { useEffect, useRef, type MouseEvent } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ChevronDownIcon, ChevronRightIcon, RepeatIcon } from "lucide-react";
import { dueCountText, dueStepText, type DueStepView } from "@orbitutor/core";
import { blurAfterPointerClick, FOCUS_RING } from "#ui/components/focus-hygiene.ts";
import { useStepPracticeStart } from "#ui/components/plan-practice.tsx";
import { RingIcon } from "#ui/components/plan-strength.tsx";
import { useAppFacts } from "#ui/providers.tsx";
import { refreshDuePractice, setDuePracticeOpen, useDuePractice, type DuePracticeToday } from "#ui/components/due-practice-store.ts";

export const DUE_READ_ERROR = "The due practice could not be read.";

/** The section's body: the rows, or the error line. */
export function DuePracticeSection({
	due,
	busy,
	error,
	onPractice,
	onRetry,
	onCloseError,
}: {
	due: DuePracticeToday;
	/** A practice starts now: the rows wait. */
	busy: boolean;
	/** Why the last start failed. */
	error: string | null;
	onPractice: (step: DueStepView) => void;
	onRetry: () => void;
	onCloseError: () => void;
}) {
	const { steps, failed, open, now } = due;
	const toggleRef = useRef<HTMLButtonElement>(null);
	/** "Try again" and "Close" leave the page after their click: a keyboard learner continues at the title. */
	const leave = (e: MouseEvent<HTMLButtonElement>, action: () => void) => {
		if (e.detail === 0) toggleRef.current?.focus();
		else blurAfterPointerClick(e);
		action();
	};
	if (steps.length === 0 && !failed && !error) return null;
	const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
	return (
		<section
			aria-label="Due practice"
			data-testid="due-practice"
			className="mb-2 rounded-xl border bg-card/90 text-xs shadow-lg backdrop-blur"
		>
			<button
				ref={toggleRef}
				type="button"
				aria-expanded={open}
				data-testid="due-practice-toggle"
				onClick={(e) => {
					blurAfterPointerClick(e);
					setDuePracticeOpen(!open);
				}}
				className={`flex w-full items-center gap-1.5 rounded-xl px-3 py-2 text-left font-medium transition-colors hover:bg-accent ${FOCUS_RING}`}
			>
				<Chevron aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
				<span className="flex-1">Due practice</span>
				{steps.length > 0 && (
					<span data-testid="due-practice-count" aria-label={dueCountText(steps.length)} className="tabular-nums text-muted-foreground">
						{steps.length}
					</span>
				)}
			</button>
			{open && (
				<div className="px-1.5 pb-1.5">
					{failed && (
						<div className="flex items-center justify-between gap-2 px-1.5 pb-1">
							<p role="alert" data-testid="due-practice-read-error" className="text-muted-foreground">{DUE_READ_ERROR}</p>
							<button type="button" data-testid="due-practice-retry" onClick={(e) => leave(e, onRetry)} className={`shrink-0 rounded-md px-2 py-1 hover:bg-accent ${FOCUS_RING}`}>
								Try again
							</button>
						</div>
					)}
					{error && (
						<div className="flex items-center justify-between gap-2 px-1.5 pb-1">
							<p role="alert" data-testid="due-practice-error" className="text-destructive">{error}</p>
							<button type="button" data-testid="due-practice-error-close" onClick={(e) => leave(e, onCloseError)} className={`shrink-0 rounded-md px-2 py-1 hover:bg-accent ${FOCUS_RING}`}>
								Close
							</button>
						</div>
					)}
					<ul className="max-h-[min(9rem,24dvh)] overflow-y-auto">
						{steps.map((step) => (
							<li key={`${step.lessonChatId}/${step.stepId}`}>
								<button
									type="button"
									data-testid="due-step"
									// Not "disabled": the browser would take the focus away from the
									// row, and a keyboard learner would lose the place after a failed start.
									aria-disabled={busy}
									title={`Practice this step: ${step.stepTitle} (${step.lessonTitle})`}
									onClick={(e) => {
										blurAfterPointerClick(e);
										if (!busy) onPractice(step);
									}}
									className={`flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-accent aria-disabled:opacity-50 ${FOCUS_RING}`}
								>
									<RingIcon level={step.level} />
									<span data-testid="due-step-title" className="min-w-0 truncate text-foreground">{step.stepTitle}</span>
									<span data-testid="due-step-lesson" className="min-w-0 flex-1 truncate text-muted-foreground">{step.lessonTitle}</span>
									<span data-testid="due-step-text" className="shrink-0 text-muted-foreground">{dueStepText(step, now)}</span>
								</button>
							</li>
						))}
					</ul>
				</div>
			)}
		</section>
	);
}

/** The section of the home screen (web app: /chat/new) with its data and the practice start. */
export function DuePracticeControl() {
	const due = useDuePractice();
	const { busy, error, clearError, start, setup } = useStepPracticeStart();
	// A refused start can mean that the list is old (the lesson was deleted,
	// or its plan changed): read it again.
	useEffect(() => {
		if (error) refreshDuePractice();
	}, [error]);
	return (
		<>
			<DuePracticeSection
				due={due}
				busy={busy}
				error={error}
				onPractice={(step) => start({ lessonChatId: step.lessonChatId, stepIds: [step.stepId] }, [step.stepTitle])}
				onRetry={refreshDuePractice}
				onCloseError={clearError}
			/>
			{setup}
		</>
	);
}

/** The sidebar's "Due practice" row with the count. It opens the page that has
 *  the section: the home screen, or /chat/new in an app with no home screen. */
export function DuePracticeSidebarEntry({ closeDrawer }: {
	/** The sidebar covers the page (phone widths): close it. */
	closeDrawer?: () => void;
}) {
	const router = useRouter();
	const pathname = usePathname();
	const { newSessionIsHome } = useAppFacts();
	const { steps } = useDuePractice();
	if (steps.length === 0) return null;
	return (
		<button
			type="button"
			data-testid="sidebar-due-practice"
			title={dueCountText(steps.length)}
			onClick={() => {
				setDuePracticeOpen(true);
				closeDrawer?.();
				if (!newSessionIsHome) router.push("/");
				// Already on the page: stay, so that the draft (text, mode, picks) is safe.
				else if (pathname !== "/chat/new") router.push("/chat/new");
			}}
			className="mx-3 mb-2 flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
		>
			<RepeatIcon aria-hidden="true" className="size-3 shrink-0" />
			<span className="min-w-0 truncate">Due practice</span>
			<span data-testid="sidebar-due-count" className="ml-auto tabular-nums">{steps.length}</span>
		</button>
	);
}
