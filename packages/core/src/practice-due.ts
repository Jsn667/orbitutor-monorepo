/**
 * The due list of spaced practice (slice L3, docs/practice/PLAN.md 4.6,
 * route `GET /api/practice/due`): the due steps of all lessons, most overdue
 * first, and the response parser that the desktop, the web app and the
 * phone use.
 *
 * "Due" is a local calendar day (the same rule as the text "Due today" of
 * the strength ring), and only the learner's device knows that day. Thus the
 * server sends each step that is due inside a window that holds the rest of
 * every local day, and the client keeps the steps of its own day
 * (`dueToday`).
 *
 * Pure: no `node:` import, no clock (the callers give "now").
 */
import type { ChatKind } from "./contracts/chat.ts";
import type { PlanTree } from "./contracts/plan.ts";
import { DAY_MS, daysUntilDue, dueText, stepKey, strengthLabel, strengthLevel, type StepPracticeState } from "./practice-ledger.ts";
import { parseStepFields, type PracticeStepView } from "./practice-steps.ts";

/** The server sends the steps that are due until now plus this time. A
 *  local day has at most 25 hours; the rest allows for a client clock that
 *  is not exact. */
export const DUE_WINDOW_MS = 2 * DAY_MS;

/** One step of the due list. */
export interface DueStepView extends Omit<PracticeStepView, "completedAt"> {
	lessonChatId: string;
	lessonTitle: string;
	stepTitle: string;
}

/** The body of `GET /api/practice/due`. */
export interface PracticeDueResponse {
	/** Most overdue first. */
	steps: DueStepView[];
}

/** The parts of a chat record that the due list needs. */
export interface DueLesson {
	id: string;
	title: string;
	kind?: ChatKind;
	tree?: PlanTree | null;
	/** The family id of a copy: two versions of one lesson (ADR 0005). The
	 *  practice state belongs to the family. */
	conflictOf?: string;
}

/** The lesson of a chat record, without its messages and pictures (what
 *  `ChatStore.getLesson` gives). */
export function lessonOf(record: DueLesson): DueLesson {
	const { id, title, kind, tree, conflictOf } = record;
	return { id, title, ...(kind ? { kind } : {}), ...(tree ? { tree } : {}), ...(conflictOf ? { conflictOf } : {}) };
}

type StepStates = ReadonlyMap<string, StepPracticeState>;

function inWindow(state: StepPracticeState, now: number): boolean {
	return state.dueAt <= now + DUE_WINDOW_MS;
}

/** The lessons that have a step in the window. The server reads only these
 *  lessons, not every chat (ADR 0003). */
export function dueLessonIds(states: StepStates, now: number): string[] {
	const ids = new Set<string>();
	for (const state of states.values()) if (inWindow(state, now)) ids.add(state.lessonChatId);
	return [...ids];
}

/**
 * The steps of `lessons` in the window, most overdue first. A lesson that is
 * not in `lessons` (it was deleted) and a step that is not in the current
 * plan do not show; their ledger lines stay (PLAN.md 6). A step of a lesson
 * with two versions shows one time, with the first version that has it.
 */
export function dueStepViews(states: StepStates, lessons: readonly DueLesson[], now: number): DueStepView[] {
	const due: { dueAt: number; view: DueStepView }[] = [];
	const shown = new Set<string>();
	const familyFirst = [...lessons.filter((lesson) => !lesson.conflictOf), ...lessons.filter((lesson) => lesson.conflictOf)];
	for (const lesson of familyFirst) {
		if (lesson.kind === "practice") continue;
		for (const node of lesson.tree?.nodes ?? []) {
			const key = stepKey(lesson.conflictOf ?? lesson.id, node.id);
			const state = states.get(key);
			if (!state || !inWindow(state, now) || shown.has(key)) continue;
			shown.add(key);
			due.push({
				dueAt: state.dueAt,
				view: {
					lessonChatId: lesson.id,
					lessonTitle: lesson.title,
					stepId: node.id,
					stepTitle: node.title,
					level: strengthLevel(state, now),
					dueAt: new Date(state.dueAt).toISOString(),
					sessions: state.sessions,
				},
			});
		}
	}
	// A stable sort: steps that are due at the same time keep the plan order.
	return due.sort((a, b) => a.dueAt - b.dueAt).map((entry) => entry.view);
}

/** The steps that are due on the local day of `now`, or before it. */
export function dueToday(steps: readonly DueStepView[], now: number): DueStepView[] {
	return steps.filter((step) => daysUntilDue(Date.parse(step.dueAt), now) <= 0);
}

/** "Weak · Overdue by 2 days": the text of one row at `now`. */
export function dueStepText(step: DueStepView, now: number): string {
	return `${strengthLabel(step.level)} · ${dueText(daysUntilDue(Date.parse(step.dueAt), now))}`;
}

/** "3 steps are due." */
export function dueCountText(count: number): string {
	if (count === 0) return "No steps are due today.";
	return count === 1 ? "1 step is due." : `${count} steps are due.`;
}

function parseDueStep(value: unknown): DueStepView | null {
	const fields = parseStepFields(value);
	if (!fields) return null;
	const { lessonChatId, lessonTitle, stepTitle } = value as Record<string, unknown>;
	if (typeof lessonChatId !== "string" || lessonChatId === "") return null;
	if (typeof lessonTitle !== "string" || typeof stepTitle !== "string") return null;
	return { lessonChatId, lessonTitle, stepTitle, ...fields };
}

/** The response body, or null when its shape is wrong. A bad step is
 *  dropped; the good steps stay. */
export function parsePracticeDueResponse(body: unknown): PracticeDueResponse | null {
	const steps = (body as { steps?: unknown } | null | undefined)?.steps;
	if (!Array.isArray(steps)) return null;
	return { steps: steps.map(parseDueStep).filter((step): step is DueStepView => step !== null) };
}
