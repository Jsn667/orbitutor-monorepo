"use client";

/**
 * The step card and practice from plan steps in the plan popup (slice L2,
 * docs/practice/PLAN.md 4.6 and 4.7), for the desktop and the web app.
 *
 * A click on a step opens its card: the title and summary, the strength
 * ring, the due text, the number of practice sessions and "Practice this
 * step", and "Show in chat" (slice L4, show-in-chat.tsx). "Practice whole topic" sits in the popup header: the most due
 * complete steps, at most 5. A start makes the practice session on the
 * server (POST /api/chats with practiceSource) and opens it; the model runs
 * when the session's first message is sent there.
 *
 * plan-block.tsx mounts three parts: usePlanPractice, PlanPracticeBar (the
 * header) and PlanStepLayer (the rings and the click targets).
 */
import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { XIcon } from "lucide-react";
import {
	MODELS_NOT_CONFIGURED_CODE,
	practicePrompt,
	ringText,
	sessionsText,
	topicPracticeSteps,
	type PlanTree,
	type PracticeSource,
	type PracticeStepView,
} from "@orbitutor/core";
import { useInteractionLayer } from "#ui/components/interaction-layers.tsx";
import type { LayoutNode, PlanLayout } from "#ui/components/plan-layout.ts";
import { StrengthNotice, StrengthRings, usePlanStrength, RingIcon, type PlanStrength } from "#ui/components/plan-strength.tsx";
import { clearOpeningPrompt, stashOpeningPrompt } from "#ui/components/opening-prompt.ts";
import { SetupDialog } from "#ui/components/setup-dialog.tsx";
import { useModelSetup } from "#ui/components/setup-cta.tsx";
import { ShowInChat, type StepChat } from "#ui/components/show-in-chat.tsx";

export type { StepChat };

export const PRACTICE_START_ERROR = "The practice could not start. Try again.";
export const PRACTICE_CONNECTION_ERROR = "The practice could not start. Check the connection, and then try again.";
/** The server's own texts that the card shows as they are. */
const SERVER_TEXTS = new Set([
	"The practice could not start. Try again.",
	"The lesson does not exist.",
	"A step is no longer in the lesson plan. Open the plan again.",
	"The practice steps are not valid.",
]);

export type PracticeStartOutcome = { kind: "open"; id: string; path: string } | { kind: "setup" } | { kind: "error"; message: string };

/** Make the practice session and keep its first message for the chat page.
 *  Never throws. */
export async function requestStepPractice(fetchImpl: typeof fetch, source: PracticeSource, prompt: string): Promise<PracticeStartOutcome> {
	let res: Response;
	try {
		res = await fetchImpl("/api/chats", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: prompt, kind: "practice", practiceSource: source }),
		});
	} catch {
		return { kind: "error", message: PRACTICE_CONNECTION_ERROR };
	}
	const body = (await res.json().catch(() => null)) as { id?: unknown; code?: unknown; error?: unknown } | null;
	if (res.status === 503 && body?.code === MODELS_NOT_CONFIGURED_CODE) return { kind: "setup" };
	if (!res.ok) {
		const text = typeof body?.error === "string" && SERVER_TEXTS.has(body.error) ? body.error : PRACTICE_START_ERROR;
		return { kind: "error", message: text };
	}
	if (typeof body?.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(body.id)) return { kind: "error", message: PRACTICE_START_ERROR };
	if (!stashOpeningPrompt(body.id, prompt)) {
		await discardPractice(fetchImpl, body.id);
		return { kind: "error", message: PRACTICE_START_ERROR };
	}
	return { kind: "open", id: body.id, path: `/chat/${body.id}` };
}

/** Delete a practice that did not open: no empty practice stays in the list
 *  (PLAN.md 6). Best effort, never throws. */
async function discardPractice(fetchImpl: typeof fetch, id: string): Promise<void> {
	clearOpeningPrompt(id);
	await fetchImpl(`/api/chats/${id}?mode=preserve-graph`, { method: "DELETE" }).catch(() => undefined);
}

export interface PlanPractice {
	chatId: string | undefined;
	tree: PlanTree | null;
	strength: PlanStrength;
	/** The step whose card is open. */
	selected: string | null;
	select: (stepId: string | null) => void;
}

/** The popup's practice state. The open card closes when the lesson
 *  changes. */
export function usePlanPractice(chatId: string | undefined, tree: PlanTree | null): PlanPractice {
	const strength = usePlanStrength(chatId);
	const [open, setOpen] = useState<{ chatId: string | undefined; stepId: string } | null>(null);
	const selected = open && open.chatId === chatId && tree?.nodes.some((n) => n.id === open.stepId) ? open.stepId : null;
	return { chatId, tree, strength, selected, select: (stepId) => setOpen(stepId === null ? null : { chatId, stepId }) };
}

/** The card of one step (PLAN.md 4.7). */
export function StepCard({
	node,
	view,
	loading = false,
	loadError = null,
	busy,
	error,
	onPractice,
	onClose,
	showInChat,
	now = Date.now(),
}: {
	node: { id: string; title: string; summary?: string };
	view: PracticeStepView | undefined;
	/** The strengths are not known yet, or their read failed. */
	loading?: boolean;
	loadError?: string | null;
	busy: boolean;
	error: string | null;
	onPractice: () => void;
	onClose: () => void;
	/** The "Show in chat" part (slice L4). */
	showInChat?: ReactNode;
	now?: number;
}) {
	// A child of the plan view: Escape closes the card first.
	const rootRef = useRef<HTMLDivElement>(null);
	useInteractionLayer({ kind: "popup", enabled: true, rootRef, onClose: () => { onClose(); return "closed"; } });
	return (
		<div
			ref={rootRef}
			role="dialog"
			aria-label={`Step: ${node.title}`}
			data-testid="step-card"
			className="pointer-events-auto absolute top-full right-0 z-10 mt-1 w-80 max-w-full rounded-xl border bg-card p-4 text-sm shadow-lg"
		>
			<div className="flex items-start gap-2">
				<h2 className="flex-1 font-medium" data-testid="step-card-title">{node.title}</h2>
				<button type="button" aria-label="Close the step card" onClick={onClose} data-testid="step-card-close" className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground">
					<XIcon className="size-4" />
				</button>
			</div>
			{node.summary ? <p className="mt-1 text-muted-foreground" data-testid="step-card-summary">{node.summary}</p> : null}
			{view ? (
				<>
					<div className="mt-3 flex items-center gap-2 text-xs" data-testid="step-card-strength">
						<RingIcon level={view.level} />
						<span>{ringText(view, now)}</span>
					</div>
					<p className="mt-1 text-xs text-muted-foreground" data-testid="step-card-sessions">{sessionsText(view.sessions)}</p>
					<button
						type="button"
						onClick={onPractice}
						disabled={busy}
						data-testid="step-card-practice"
						className="mt-3 w-full rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
					>
						{busy ? "Starting…" : "Practice this step"}
					</button>
					{error ? <p role="alert" className="mt-2 text-xs text-destructive" data-testid="step-card-error">{error}</p> : null}
				</>
			) : loadError ? (
				<p role="alert" className="mt-3 text-xs text-destructive" data-testid="step-card-load-error">{loadError}</p>
			) : loading ? (
				<p className="mt-3 text-xs text-muted-foreground" data-testid="step-card-loading">Loading…</p>
			) : (
				<p className="mt-3 text-xs text-muted-foreground" data-testid="step-card-not-complete">
					Practice opens when the lesson moves past this step.
				</p>
			)}
			{showInChat}
		</div>
	);
}

/** The start of a practice from plan steps, with its state for a surface. */
export interface StepPracticeStart {
	/** From the click until the practice page shows, or until the start fails. */
	busy: boolean;
	/** Why the last start failed. */
	error: string | null;
	clearError: () => void;
	/** Make the practice of `source` and open it. Without model access the
	 *  setup dialog opens and no session is made. */
	start: (source: PracticeSource, stepTitles: readonly string[]) => void;
	/** The surface renders it: the setup dialog. */
	setup: ReactNode;
}

/** The one practice start of the plan popup and the due list (slice L3). */
export function useStepPracticeStart(): StepPracticeStart {
	const router = useRouter();
	const { catalog, configured, zeroKeys } = useModelSetup(true);
	const [starting, setStarting] = useState(false);
	// The old page stays on the screen while the router gets the new one. The
	// transition ends with the navigation, also when the page does not change.
	const [opening, openPage] = useTransition();
	const busy = starting || opening;
	// Two clicks can come before the next render.
	const locked = useRef(false);
	useEffect(() => {
		locked.current = busy;
	}, [busy]);
	const [error, setError] = useState<string | null>(null);
	const [setupOpen, setSetupOpen] = useState(false);
	const mounted = useRef(false);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	const clearError = useCallback(() => setError(null), []);
	const start = (source: PracticeSource, stepTitles: readonly string[]) => {
		if (source.stepIds.length === 0 || locked.current) return;
		if (catalog && (!configured || zeroKeys)) {
			setSetupOpen(true);
			return;
		}
		locked.current = true;
		setStarting(true);
		setError(null);
		void requestStepPractice(fetch, source, practicePrompt(stepTitles, source.maxProblems)).then((outcome) => {
			// The learner left the surface during the start: do not move them.
			if (!mounted.current) return outcome.kind === "open" ? discardPractice(fetch, outcome.id) : undefined;
			setStarting(false);
			if (outcome.kind === "open") return openPage(() => router.push(outcome.path));
			locked.current = false;
			if (outcome.kind === "setup") setSetupOpen(true);
			else setError(outcome.message);
		});
	};
	return { busy, error, clearError, start, setup: <SetupDialog open={setupOpen} onClose={() => setSetupOpen(false)} onDone={() => setSetupOpen(false)} /> };
}

/** Start a practice from steps of one lesson and open it (the plan popup and
 *  the welcome back card of slice L5). */
export function useStepPractice(lessonChatId: string | undefined, tree: PlanTree | null) {
	const { start: startPractice, ...rest } = useStepPracticeStart();
	const titleOf = (id: string) => tree?.nodes.find((n) => n.id === id)?.title ?? id;
	const start = (stepIds: string[], maxProblems?: number) => {
		if (lessonChatId) startPractice({ lessonChatId, stepIds, ...(maxProblems === undefined ? {} : { maxProblems }) }, stepIds.map(titleOf));
	};
	return { ...rest, start };
}

/** The popup header's practice part: the error line of the strength read,
 *  "Practice whole topic", the start error, the open card and the setup
 *  dialog. */
export function PlanPracticeBar({ practice, chat }: { practice: PlanPractice; chat?: StepChat }) {
	const { chatId, tree, strength, selected } = practice;
	const { busy, error, clearError, start, setup } = useStepPractice(chatId, tree);
	useEffect(clearError, [clearError, chatId, selected]);
	const topic = topicPracticeSteps([...strength.views.values()]);

	const node = selected ? tree?.nodes.find((n) => n.id === selected) : undefined;
	return (
		<>
			<StrengthNotice strength={strength} />
			{topic.length > 0 && (
				<button
					type="button"
					onClick={() => start(topic)}
					disabled={busy}
					data-testid="plan-practice-topic"
					className="shrink-0 rounded-lg border px-2 py-1 text-xs font-medium transition-colors hover:bg-accent disabled:opacity-50"
				>
					Practice whole topic
				</button>
			)}
			{error && !node ? (
				<span role="alert" className="text-xs text-destructive" data-testid="plan-practice-error">{error}</span>
			) : null}
			{node ? (
				<StepCard
					node={node}
					view={strength.views.get(node.id)}
					loading={strength.loading}
					loadError={strength.error}
					busy={busy}
					error={error}
					onPractice={() => start([node.id])}
					onClose={() => practice.select(null)}
					showInChat={chat && tree ? <ShowInChat chat={chat} tree={tree} stepId={node.id} deleted={strength.deleted === true} /> : null}
				/>
			) : null}
			{setup}
		</>
	);
}

/** The rings and a click target on each step: the same box and viewBox as
 *  PlanDiagram with `naturalSize` and `pad`. */
export function PlanStepLayer({ practice, layout, nodes, pad }: { practice: PlanPractice; layout: PlanLayout; nodes: readonly LayoutNode[]; pad: number }) {
	const ox = (layout.originX ?? 0) - pad;
	const oy = (layout.originY ?? 0) - pad;
	return (
		<>
			<div className="absolute top-0 left-0" data-testid="plan-step-targets">
				{nodes.map((node) => {
					const x = layout.x.get(node.id);
					const y = layout.y.get(node.id);
					if (x === undefined || y === undefined) return null;
					return (
						<button
							key={node.id}
							type="button"
							data-plan-step="" // plan-block.tsx: a drag from here still pans
							aria-label={`Open the card of the step ${node.title}`}
							aria-pressed={practice.selected === node.id}
							data-testid={`plan-step-target-${node.id}`}
							onClick={() => practice.select(node.id)}
							className="absolute cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-ring"
							style={{ left: x - ox, top: y - oy, width: layout.nodeW.get(node.id) ?? 0, height: layout.nodeH.get(node.id) ?? 0 }}
						/>
					);
				})}
			</div>
			<StrengthRings strength={practice.strength} layout={layout} nodes={nodes} pad={pad} />
		</>
	);
}
