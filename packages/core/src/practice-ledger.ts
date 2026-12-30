/**
 * The review ledger of spaced practice (docs/practice/PLAN.md 4.2 to 4.5,
 * ADR 0003): the event types and their line parser, the grade map, the
 * replay with FSRS, the 4 strength levels, the due text and the step
 * completions from a lesson transcript.
 *
 * The step state is never stored. Each reader replays the ledger.
 * Pure: no `node:` import, no clock (the callers give "now").
 */
import type { PlanTree } from "./contracts/plan.ts";
import { planRunsLh, type PlanRun } from "./contracts/plan.ts";
import type { LhMessage } from "./native-messages.ts";
import { type FsrsGrade, type MemoryState, retrievability, scheduleReview } from "./practice-fsrs.ts";

export const DAY_MS = 24 * 60 * 60 * 1000;
/** The first practice is due this many days after the step is complete. */
export const FIRST_PRACTICE_DAYS = 1;

/** The grade of one practice session for one step (PLAN.md 4.4). */
export type PracticeGrade = "again" | "hard" | "good";

/** Where a line came from in a sync (ADR 0005, section 6). A line of this device has no mark. */
export interface LineOrigin {
	/** The device that sent the lesson or the session of the line. */
	device?: string;
	/** Only on a phone: the computer that sent the line. */
	carrier?: string;
}

/** The lesson moved past the step. */
export interface CompletedEvent extends LineOrigin {
	type: "completed";
	lessonChatId: string;
	stepId: string;
	/** ISO time. */
	at: string;
}

/** One practice session's result for the step (the lowest grade in it). */
export interface ReviewEvent extends LineOrigin {
	type: "review";
	lessonChatId: string;
	stepId: string;
	practiceChatId: string;
	grade: PracticeGrade;
	at: string;
}

/** The one-time backfill of `completed` events for the old lessons ran
 *  (ADR 0003, amendment of slice L1). The replay ignores it. */
export interface BackfillEvent {
	type: "backfill";
	version: 1;
	at: string;
}

export type PracticeEvent = CompletedEvent | ReviewEvent | BackfillEvent;

const GRADES: Record<string, PracticeGrade> = {
	solved: "good",
	solvedWithHints: "hard",
	movedOn: "again",
	surrendered: "again",
};

/** The grade for a `conclude` outcome; null for `dismissed` (no review). */
export function gradeForOutcome(outcome: string): PracticeGrade | null {
	return Object.hasOwn(GRADES, outcome) ? GRADES[outcome]! : null;
}

const FSRS_GRADE: Record<PracticeGrade, FsrsGrade> = { again: 1, hard: 2, good: 3 };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

function isTime(value: unknown): value is string {
	return typeof value === "string" && Number.isFinite(Date.parse(value));
}

/** One ledger event from a parsed line, or null when its shape is wrong.
 *  Keeps only the known fields. */
export function parsePracticeEvent(value: unknown): PracticeEvent | null {
	if (!isRecord(value) || !isTime(value.at)) return null;
	const at = value.at;
	if (value.type === "backfill") return value.version === 1 ? { type: "backfill", version: 1, at } : null;
	if (!isId(value.lessonChatId) || !isId(value.stepId)) return null;
	const { lessonChatId, stepId, device, carrier } = value;
	const origin: LineOrigin = { ...(isId(device) ? { device } : {}), ...(isId(carrier) ? { carrier } : {}) };
	if (value.type === "completed") return { type: "completed", lessonChatId, stepId, at, ...origin };
	if (value.type !== "review" || !isId(value.practiceChatId)) return null;
	const grade = value.grade;
	if (grade !== "again" && grade !== "hard" && grade !== "good") return null;
	return { type: "review", lessonChatId, stepId, practiceChatId: value.practiceChatId, grade, at, ...origin };
}

/** One ledger line (no line end). */
export function serializePracticeEvent(event: PracticeEvent): string {
	return JSON.stringify(event);
}

/** The events of a ledger text. Broken lines are skipped and counted
 *  (PLAN.md 6: the good lines still give their steps). */
export function parseLedgerText(text: string): { events: PracticeEvent[]; brokenLines: number } {
	return parseLedgerLines(text.split("\n"));
}

/** The events of ledger lines, one event in each string (a file line, or
 *  the json text of a database row, which can span lines). Broken strings
 *  are skipped and counted. */
export function parseLedgerLines(lines: readonly string[]): { events: PracticeEvent[]; brokenLines: number } {
	const events: PracticeEvent[] = [];
	let brokenLines = 0;
	for (const line of lines) {
		if (line.trim() === "") continue;
		let event: PracticeEvent | null = null;
		try {
			event = parsePracticeEvent(JSON.parse(line));
		} catch {
			event = null;
		}
		if (event) events.push(event);
		else brokenLines += 1;
	}
	return { events, brokenLines };
}

/** The replayed state of one step. Never stored. */
export interface StepPracticeState {
	lessonChatId: string;
	stepId: string;
	/** Epoch ms of the first completion; null when only reviews exist. */
	completedAt: number | null;
	/** The number of practice sessions (reviews). */
	sessions: number;
	/** The FSRS state; null before the first review. */
	memory: MemoryState | null;
	lastReviewAt: number | null;
	/** Epoch ms when the next practice is due. */
	dueAt: number;
}

/** The map key of a step. */
export function stepKey(lessonChatId: string, stepId: string): string {
	return `${lessonChatId}\u0000${stepId}`;
}

/** The order of the grades: a session keeps the lowest. */
export const GRADE_RANK: Record<PracticeGrade, number> = { again: 0, hard: 1, good: 2 };

/** One review for each step in each practice session (PLAN.md 4.4): the
 *  lowest grade of the session's lines, at the time of its first line. A
 *  later line of the same session can only lower the grade. */
function sessionReviews(timed: readonly { event: CompletedEvent | ReviewEvent; at: number }[]): { event: CompletedEvent | ReviewEvent; at: number }[] {
	const firstOfSession = new Map<string, { event: ReviewEvent; at: number }>();
	const out: { event: CompletedEvent | ReviewEvent; at: number }[] = [];
	for (const item of timed) {
		if (item.event.type === "completed") {
			out.push(item);
			continue;
		}
		const key = `${stepKey(item.event.lessonChatId, item.event.stepId)}\u0000${item.event.practiceChatId}`;
		const first = firstOfSession.get(key);
		if (!first) {
			const copy = { event: { ...item.event }, at: item.at };
			firstOfSession.set(key, copy);
			out.push(copy);
		} else if (GRADE_RANK[item.event.grade] < GRADE_RANK[first.event.grade]) {
			first.event.grade = item.event.grade;
		}
	}
	return out;
}

/** Replay the ledger: one state for each step with an event. Events are
 *  sorted by time first (a backfill line can come after newer lines). */
export function replayLedger(events: readonly PracticeEvent[]): Map<string, StepPracticeState> {
	const timed = sessionReviews(
		events
			.filter((event): event is CompletedEvent | ReviewEvent => event.type !== "backfill")
			.map((event) => ({ event, at: Date.parse(event.at) }))
			.sort((a, b) => a.at - b.at), // a stable sort: events at the same time keep the line order
	);
	const states = new Map<string, StepPracticeState>();
	for (const { event, at } of timed) {
		const key = stepKey(event.lessonChatId, event.stepId);
		let state = states.get(key);
		if (!state) {
			state = { lessonChatId: event.lessonChatId, stepId: event.stepId, completedAt: null, sessions: 0, memory: null, lastReviewAt: null, dueAt: at };
			states.set(key, state);
		}
		if (event.type === "completed") {
			if (state.completedAt !== null) continue;
			state.completedAt = at;
			if (state.memory === null) state.dueAt = at + FIRST_PRACTICE_DAYS * DAY_MS;
			continue;
		}
		const elapsedDays = state.lastReviewAt === null ? 0 : Math.floor((at - state.lastReviewAt) / DAY_MS);
		const next = scheduleReview(state.memory, elapsedDays, FSRS_GRADE[event.grade]);
		state.memory = next.memory;
		state.lastReviewAt = at;
		state.sessions += 1;
		state.dueAt = at + next.intervalDays * DAY_MS;
	}
	return states;
}

// ─── strength (PLAN.md 4.5) ──────────────────────────────────────────────────

export type StrengthLevel = "new" | "weak" | "okay" | "strong";

/** The level thresholds: recall chance R now, and stability S in days. */
export const STRENGTH_THRESHOLDS = Object.freeze({ okayRecall: 0.8, strongRecall: 0.9, strongStabilityDays: 14 });

/** The level of a step at `now` (epoch ms). */
export function strengthLevel(state: StepPracticeState, now: number): StrengthLevel {
	if (state.memory === null || state.lastReviewAt === null) return "new";
	const recall = retrievability(Math.max(0, now - state.lastReviewAt) / DAY_MS, state.memory.stability);
	if (recall >= STRENGTH_THRESHOLDS.strongRecall && state.memory.stability >= STRENGTH_THRESHOLDS.strongStabilityDays) return "strong";
	return recall >= STRENGTH_THRESHOLDS.okayRecall ? "okay" : "weak";
}

const LABELS: Record<StrengthLevel, string> = { new: "New", weak: "Weak", okay: "Okay", strong: "Strong" };

/** The text of a level. */
export function strengthLabel(level: StrengthLevel): string {
	return LABELS[level];
}

// ─── due text ────────────────────────────────────────────────────────────────

/** The local calendar day of `ms` as a day count (local time zone of the
 *  runtime: the learner's device). */
export function localDayNumber(ms: number): number {
	const date = new Date(ms);
	return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
}

/** Calendar days from `now` to `dueAt`: 0 today, 1 tomorrow, -1 yesterday. */
export function daysUntilDue(dueAt: number, now: number): number {
	return localDayNumber(dueAt) - localDayNumber(now);
}

/** "Due today", "Due tomorrow", "Due in 3 days" or "Overdue by 2 days". */
export function dueText(daysUntil: number): string {
	if (daysUntil === 0) return "Due today";
	if (daysUntil === 1) return "Due tomorrow";
	if (daysUntil > 1) return `Due in ${daysUntil} days`;
	return daysUntil === -1 ? "Overdue by 1 day" : `Overdue by ${-daysUntil} days`;
}

// ─── step completions (PLAN.md 4.2) ──────────────────────────────────────────

/** The largest epoch ms that a Date can hold (ECMAScript: 8.64e15). */
const MAX_DATE_MS = 8.64e15;

function isDateTime(value: unknown): value is number {
	return typeof value === "number" && Math.abs(value) <= MAX_DATE_MS;
}

/** A step that the lesson moved past, and when. */
export interface StepCompletion {
	stepId: string;
	/** Epoch ms of the message with the first call on the later step; null
	 *  when that message has no time. */
	at: number | null;
}

/** The steps that are complete in a lesson transcript, in order. A step is
 *  complete when the lesson moves past it (it becomes "visited" in the plan
 *  statuses). A revisit keeps the first completion. */
export function stepCompletions(tree: PlanTree, messages: readonly LhMessage[]): StepCompletion[] {
	const runs = planRunsLh(tree, messages);
	return firstOfEach(runs.slice(1).map((next, i) => ({ stepId: runs[i]!.nodeId, at: timeOf(messages, next) })));
}

const timeOf = (messages: readonly LhMessage[], run: PlanRun): number | null => {
	const { timestamp } = messages[run.messageIndex] as { timestamp?: unknown };
	return isDateTime(timestamp) ? timestamp : null;
};
function firstOfEach(completions: readonly StepCompletion[]): StepCompletion[] {
	const seen = new Set<string>();
	return completions.filter(({ stepId }) => !seen.has(stepId) && seen.add(stepId));
}

/**
 * The steps that the learner completed on this computer (ADR 0005, section 6).
 * A phone can add messages, and it can put own messages in another sequence or
 * leave some out. Thus the messages of another device do not count, and a step
 * is complete only when a later step has a later time. A time in the future came
 * from a wrong clock, so each step after it with a past time is later. A call
 * that the app refused is no step: a plan of a phone can have its step id.
 */
export function ownCompletions(tree: PlanTree, all: readonly LhMessage[], now: number): StepCompletion[] {
	const messages = all.filter((m) => !m.received);
	const refused = new Set(messages.flatMap((m) => (m.role === "toolResult" && m.isError ? [m.toolCallId] : [])));
	const out: StepCompletion[] = [];
	// The steps that have no later step yet, the newest one last.
	const open: { stepId: string; time: number }[] = [];
	for (const run of planRunsLh(tree, messages, refused)) {
		const at = timeOf(messages, run);
		const next = at ?? Number.POSITIVE_INFINITY;
		const isBefore = (time: number) => time <= next || (time > now && next <= now);
		while (open.length > 0 && isBefore(open.at(-1)!.time)) {
			const { stepId } = open.pop()!;
			if (stepId !== run.nodeId) out.push({ stepId, at });
		}
		open.push({ stepId: run.nodeId, time: at ?? Number.NEGATIVE_INFINITY });
	}
	return firstOfEach(out);
}
