/**
 * The strength ring of each complete plan step (slice L1,
 * docs/practice/PLAN.md 4.5): the plan popup reads
 * GET /api/practice/steps?lesson=<chatId> and draws a ring at the top-right
 * corner of each complete step. The ring fills by level (New: empty and
 * dashed, Weak, Okay, Strong: full). Its title says the level and the due
 * text, for example "New · Due tomorrow". Steps that are not complete show
 * no ring.
 *
 * The rings are an overlay svg with the same viewBox as PlanDiagram, so the
 * diagram itself does not change.
 */
import { useEffect, useState } from "react";
import { STEP_LESSON_DELETED, parsePracticeStepsResponse, ringText, type PracticeStepView, type StrengthLevel } from "@orbitutor/core";
import type { LayoutNode, PlanLayout } from "#ui/components/plan-layout.ts";
import { useNotifyHub } from "#ui/components/server-events.tsx";

export interface PlanStrength {
	/** The complete steps by step id. */
	views: ReadonlyMap<string, PracticeStepView>;
	/** A message for the learner when the data could not load. */
	error: string | null;
	/** The server says that the lesson does not exist anymore. */
	deleted?: boolean;
	/** True until the first read ends: a step with no view is not known yet. */
	loading?: boolean;
}

const NONE: PlanStrength = { views: new Map(), error: null };
const LOADING: PlanStrength = { ...NONE, loading: true };
const LOAD_ERROR = "Step strength could not load.";

/** One read of the lesson's step strengths. Never throws: a refusal, a bad
 *  body or no connection gives no rings and a clear error line. */
export async function loadPlanStrength(fetchImpl: typeof fetch, chatId: string): Promise<PlanStrength> {
	try {
		const res = await fetchImpl(`/api/practice/steps?lesson=${encodeURIComponent(chatId)}`);
		if (res.status === 404) return { views: new Map(), error: STEP_LESSON_DELETED, deleted: true };
		const body = res.ok ? parsePracticeStepsResponse(await res.json()) : null;
		if (!body) return { views: new Map(), error: LOAD_ERROR };
		return { views: new Map(body.steps.map((step) => [step.stepId, step])), error: null };
	} catch {
		return { views: new Map(), error: LOAD_ERROR };
	}
}

/** The step strengths of lesson `chatId`: read when the popup opens, and
 *  again when a turn of this lesson settles (the server writes `completed`
 *  events when it saves the turn). No id: no read, no rings. */
export function usePlanStrength(chatId: string | undefined): PlanStrength {
	// Kept with its lesson id: another lesson's rings never show.
	const [read, setRead] = useState<{ chatId: string; strength: PlanStrength } | null>(null);
	const [settled, setSettled] = useState(0);
	const hub = useNotifyHub();
	useEffect(() => {
		if (!hub || !chatId) return;
		const off = hub.subscribe("turn-settled", (payload) => {
			if (payload.chatId === chatId) setSettled((n) => n + 1);
		});
		return () => {
			off();
		};
	}, [hub, chatId]);
	useEffect(() => {
		if (!chatId) return;
		let live = true;
		void loadPlanStrength(fetch, chatId).then((strength) => {
			if (live) setRead({ chatId, strength });
		});
		return () => {
			live = false;
		};
	}, [chatId, settled]);
	return read && read.chatId === chatId ? read.strength : chatId ? LOADING : NONE;
}

/** The filled part of the ring for each level (0 to 1). */
export function ringArc(level: StrengthLevel): number {
	return { new: 0, weak: 1 / 3, okay: 2 / 3, strong: 1 }[level];
}

const RING_COLOR: Record<StrengthLevel, string> = {
	new: "stroke-muted-foreground",
	weak: "stroke-warning",
	okay: "stroke-primary",
	strong: "stroke-success",
};
const RADIUS = 7;
const STROKE = 2.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** The circles of one ring, centred on (0, 0). */
function RingShape({ level }: { level: StrengthLevel }) {
	const arc = ringArc(level);
	return (
		<>
			<circle r={RADIUS + STROKE} className="fill-background" />
			<circle
				r={RADIUS}
				className={`fill-none ${level === "new" ? RING_COLOR.new : "stroke-border"}`}
				strokeWidth={STROKE}
				strokeDasharray={level === "new" ? "3 2.5" : undefined}
			/>
			{arc > 0 && (
				<circle
					r={RADIUS}
					className={`fill-none ${RING_COLOR[level]}`}
					strokeWidth={STROKE}
					strokeDasharray={`${arc * CIRCUMFERENCE} ${CIRCUMFERENCE}`}
					transform="rotate(-90)"
				/>
			)}
		</>
	);
}

function Ring({ view, title, x, y, now }: { view: PracticeStepView; title: string; x: number; y: number; now: number }) {
	return (
		<g transform={`translate(${x}, ${y})`} className="pointer-events-auto" data-testid={`plan-ring-${view.stepId}`} data-level={view.level}>
			<title>{`${title}: ${ringText(view, now)}`}</title>
			<RingShape level={view.level} />
		</g>
	);
}

/** One ring as an inline icon (the step card). */
export function RingIcon({ level }: { level: StrengthLevel }) {
	const size = 2 * (RADIUS + STROKE);
	return (
		<svg width={size} height={size} viewBox={`${-size / 2} ${-size / 2} ${size} ${size}`} aria-hidden="true" className="shrink-0" data-testid="ring-icon" data-level={level}>
			<RingShape level={level} />
		</svg>
	);
}

/** The ring overlay: the same box and viewBox as PlanDiagram with
 *  `naturalSize` and `pad`. Renders nothing with no complete step. */
export function StrengthRings({
	strength,
	layout,
	nodes,
	pad,
	now = Date.now(),
}: {
	strength: PlanStrength;
	layout: PlanLayout;
	nodes: readonly LayoutNode[];
	pad: number;
	now?: number;
}) {
	if (strength.views.size === 0) return null;
	const width = Math.max(layout.width, 1) + 2 * pad;
	const height = Math.max(layout.height, 1) + 2 * pad;
	const ox = (layout.originX ?? 0) - pad;
	const oy = (layout.originY ?? 0) - pad;
	return (
		<svg
			viewBox={`${ox} ${oy} ${width} ${height}`}
			width={width}
			height={height}
			className="pointer-events-none absolute top-0 left-0 overflow-visible"
			aria-hidden={false}
			role="group"
			aria-label="Step strength"
		>
			{nodes.map((node) => {
				const view = strength.views.get(node.id);
				const x = layout.x.get(node.id);
				const y = layout.y.get(node.id);
				if (!view || x === undefined || y === undefined) return null;
				return <Ring key={node.id} view={view} title={node.title} x={x + (layout.nodeW.get(node.id) ?? 0)} y={y} now={now} />;
			})}
		</svg>
	);
}

/** The error line for the popup header; nothing when the data loaded. */
export function StrengthNotice({ strength }: { strength: PlanStrength }) {
	if (!strength.error) return null;
	return (
		<span className="text-xs text-muted-foreground" role="status" data-testid="plan-strength-error">
			{strength.error}
		</span>
	);
}
