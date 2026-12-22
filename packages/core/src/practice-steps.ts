/**
 * The step views of one lesson for the strength ring (docs/practice/PLAN.md
 * 4.5, route `GET /api/practice/steps?lesson=<chatId>`), and the response
 * parser that the desktop, the web app and the phone use.
 *
 * Pure: no `node:` import, no clock (the callers give "now").
 */
import type { PlanTree } from "./contracts/plan.ts";
import { daysUntilDue, dueText, stepKey, strengthLabel, strengthLevel, type StepPracticeState, type StrengthLevel } from "./practice-ledger.ts";

/** One complete step as the clients show it. */
export interface PracticeStepView {
	stepId: string;
	level: StrengthLevel;
	/** ISO time of the first completion; null when only reviews exist. */
	completedAt: string | null;
	/** ISO time when the next practice is due. */
	dueAt: string;
	/** The number of practice sessions. */
	sessions: number;
}

/** The body of `GET /api/practice/steps?lesson=<chatId>`. */
export interface PracticeStepsResponse {
	lessonChatId: string;
	/** The complete steps of the lesson's current plan, in plan order. */
	steps: PracticeStepView[];
}

/**
 * The views of the steps of `tree` that have ledger state. A step that is
 * not in the current plan does not show (PLAN.md 6: a new plan_init can
 * drop a step; its ledger lines stay).
 */
export function lessonStepViews(
	lessonChatId: string,
	tree: PlanTree | null | undefined,
	states: ReadonlyMap<string, StepPracticeState>,
	now: number,
): PracticeStepView[] {
	if (!tree) return [];
	const views: PracticeStepView[] = [];
	for (const node of tree.nodes) {
		const state = states.get(stepKey(lessonChatId, node.id));
		if (!state) continue;
		views.push({
			stepId: node.id,
			level: strengthLevel(state, now),
			completedAt: state.completedAt === null ? null : new Date(state.completedAt).toISOString(),
			dueAt: new Date(state.dueAt).toISOString(),
			sessions: state.sessions,
		});
	}
	return views;
}

const LEVELS: readonly string[] = ["new", "weak", "okay", "strong"];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTime(value: unknown): value is string {
	return typeof value === "string" && Number.isFinite(Date.parse(value));
}

/** The checked fields that each step view has (the steps of a lesson and the
 *  due list), or null when one is wrong. */
export function parseStepFields(value: unknown): Omit<PracticeStepView, "completedAt"> | null {
	if (!isRecord(value)) return null;
	const { stepId, level, dueAt, sessions } = value;
	if (typeof stepId !== "string" || stepId === "" || typeof level !== "string" || !LEVELS.includes(level)) return null;
	if (!isTime(dueAt)) return null;
	if (typeof sessions !== "number" || !Number.isSafeInteger(sessions) || sessions < 0) return null;
	return { stepId, level: level as StrengthLevel, dueAt, sessions };
}

function parseStep(value: unknown): PracticeStepView | null {
	const fields = parseStepFields(value);
	if (!fields) return null;
	const { completedAt } = value as { completedAt?: unknown };
	return completedAt === null || isTime(completedAt) ? { ...fields, completedAt } : null;
}

/** The response body, or null when its shape is wrong. A bad step is
 *  dropped; the good steps stay. */
export function parsePracticeStepsResponse(body: unknown): PracticeStepsResponse | null {
	if (!isRecord(body) || typeof body.lessonChatId !== "string" || !Array.isArray(body.steps)) return null;
	const steps = body.steps.map(parseStep).filter((step): step is PracticeStepView => step !== null);
	return { lessonChatId: body.lessonChatId, steps };
}

/** The number of practice sessions of a step, for its card (slice L2). */
export function sessionsText(count: number): string {
	if (count === 0) return "No practice sessions yet";
	return count === 1 ? "1 practice session" : `${count} practice sessions`;
}

/** "New · Due tomorrow": the ring's text at `now` (local calendar days). */
export function ringText(view: PracticeStepView, now: number): string {
	return `${strengthLabel(view.level)} · ${dueText(daysUntilDue(Date.parse(view.dueAt), now))}`;
}
