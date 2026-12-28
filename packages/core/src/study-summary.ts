/**
 * The study summary of slice L6 (docs/practice/PLAN.md 4.9): study days in
 * the learner's time zone, the run with rest days, the month calendar and
 * the counts. Calm by design: no loss text, no notifications.
 *
 * - A study day is a local calendar day with at least one learner message
 *   in a lesson or at least one concluded practice problem. A dismissed
 *   problem is no study (it gives no review either, PLAN.md 4.4).
 * - Each Monday-to-Sunday week has REST_DAYS_PER_WEEK rest days. A day with
 *   no study uses one automatically. The run ends on the next missed day in
 *   a week after the rest days are used. Only the missed days inside the
 *   run count, so a new run always starts with the full rest days of its
 *   week. Today is not a missed day before it is over.
 *
 * Days are whole "day numbers" (days since 1970-01-01 of the local civil
 * date). Each timestamp converts to a local date once, through Intl; all
 * later day arithmetic is on civil dates, so daylight saving changes cannot
 * move a day boundary. Pure: no DOM, no React, no `node:` import.
 */

import type { ChatKind } from "./contracts/chat.ts";
import { PRACTICE_CONCLUDE_TOOL, nativeInputCause, type LhMessage } from "./native-messages.ts";

/** The rest days in each Monday-to-Sunday week. */
export const REST_DAYS_PER_WEEK = 2;
/** The least study activities (learner messages and concluded problems)
 *  in one day for calendar shades 1, 2 and 3. Shade 0 is no study. */
export const SHADE_THRESHOLDS = [1, 5, 15] as const;
/** The longest time zone name that the summary accepts. IANA names are short. */
export const MAX_TIME_ZONE_LENGTH = 64;

const MS_PER_DAY = 86_400_000;
/** The outcomes of `conclude` that count as a solved problem. */
const SOLVED_OUTCOMES: ReadonlySet<unknown> = new Set(["solved", "solvedWithHints"]);
/** The synthesized outcome of a problem that the learner dismissed: no study. */
const DISMISSED = "dismissed";

/** The part of a chat record that the summary reads. */
export interface StudyChat {
	id: string;
	/** Absent reads as teach (a lesson). */
	kind?: ChatKind;
	/** The family id of a copy: two versions of one lesson (ADR 0005). */
	conflictOf?: string;
	messages: readonly LhMessage[];
}

/** One activity that makes a study day. */
export interface StudyActivity {
	/** Milliseconds since the epoch. */
	at: number;
	kind: "lesson" | "practice";
	/** A concluded problem with the outcome solved or solvedWithHints. */
	solved: boolean;
}

export interface StudyRun {
	/** The study days in the current run (0 when there is no run). */
	streak: number;
	/** The rest days that this week still has for the current run. */
	restDaysLeft: number;
	studiedToday: boolean;
}

export interface CalendarDay {
	/** "YYYY-MM-DD", local. */
	date: string;
	/** The study activities on that day. */
	count: number;
	/** 0 (no study) to 3. */
	shade: 0 | 1 | 2 | 3;
	/** The day is after today. */
	future: boolean;
}

export interface MonthCalendar {
	/** "YYYY-MM", the month of today. */
	month: string;
	/** The empty cells before the 1st in a Monday-first grid (0 to 6). */
	leadingBlanks: number;
	days: CalendarDay[];
}

export interface StudyCounts {
	lessonsStarted: number;
	practiceSessions: number;
	problemsSolved: number;
	/** The plan steps complete (first completion in the L1 review ledger).
	 *  Absent when the ledger could not be read, or from an older server. */
	stepsComplete?: number;
}

export interface StudySummary {
	/** The time zone that the days use. */
	timeZone: string;
	/** True when the requested time zone was missing or not valid, so the days use UTC. */
	timeZoneFallback: boolean;
	/** "YYYY-MM-DD", local. */
	today: string;
	streak: number;
	studiedToday: boolean;
	restDaysLeft: number;
	restDaysPerWeek: number;
	/** All study days, in total. */
	studyDays: number;
	calendar: MonthCalendar;
	/** "week" is Monday of this week to today. */
	counts: { week: StudyCounts; total: StudyCounts };
}

// ─── Time zones and days ─────────────────────────────────────────────────────

/** The formatters by canonical time zone name. The keys come only from
 *  Intl's own canonical names (a finite set), never from the request text,
 *  so case variants of one name cannot grow the map. */
const formatters = new Map<string, Intl.DateTimeFormat>();

const formatOptions = (timeZone: string): Intl.DateTimeFormatOptions => ({ timeZone, year: "numeric", month: "numeric", day: "numeric" });

function formatterFor(timeZone: string): Intl.DateTimeFormat {
	let formatter = formatters.get(timeZone);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat("en-US", formatOptions(timeZone));
		formatters.set(formatter.resolvedOptions().timeZone, formatter);
	}
	return formatter;
}

/** The time zone to use: the canonical name when the name is a valid IANA
 *  name, else UTC with `fallback`. */
export function resolveTimeZone(name: string | null | undefined): { timeZone: string; fallback: boolean } {
	if (typeof name !== "string" || name.length === 0 || name.length > MAX_TIME_ZONE_LENGTH) return { timeZone: "UTC", fallback: true };
	try {
		const canonical = new Intl.DateTimeFormat("en-US", formatOptions(name)).resolvedOptions().timeZone;
		formatterFor(canonical);
		return { timeZone: canonical, fallback: false };
	} catch {
		return { timeZone: "UTC", fallback: true };
	}
}

/** The number of cached formatters (for the cache test). */
export function cachedTimeZoneCount(): number {
	return formatters.size;
}

/** The day number of a civil date "YYYY-MM-DD". */
export function dayNumberOf(date: string): number {
	const [y, m, d] = date.split("-").map(Number) as [number, number, number];
	return Date.UTC(y, m - 1, d) / MS_PER_DAY;
}

/** The civil date "YYYY-MM-DD" of a day number. */
export function dateOfDay(day: number): string {
	return new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
}

/** The local day number of an instant in a (valid) time zone. */
export function localDayOf(at: number, timeZone: string): number {
	const parts = formatterFor(timeZone).formatToParts(at);
	const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
	return Date.UTC(part("year"), part("month") - 1, part("day")) / MS_PER_DAY;
}

/** Every UTC offset in use is a whole number of 15-minute blocks, and every
 *  change of offset starts on such a block, so one block has one local day. */
const BLOCK_MS = 15 * 60_000;

/** localDayOf for one time zone, with one Intl call for each 15-minute block. */
export function localDayMemo(timeZone: string): (at: number) => number {
	const days = new Map<number, number>();
	return (at) => {
		const block = Math.floor(at / BLOCK_MS);
		let day = days.get(block);
		if (day === undefined) {
			day = localDayOf(block * BLOCK_MS, timeZone);
			days.set(block, day);
		}
		return day;
	};
}

/** The day number of the Monday of the week of `day`. */
function mondayOf(day: number): number {
	// Day 0 (1970-01-01) was a Thursday: (day + 3) % 7 is 0 on a Monday.
	return day - ((day + 3) % 7);
}

// ─── Activities ──────────────────────────────────────────────────────────────

/** The largest time that a JS Date can hold; Intl throws on a later time. */
const MAX_TIME = 8.64e15;
/** A usable message time: a finite number from 0 to MAX_TIME (Number.isFinite refuses non-numbers). */
const validTime = (at: unknown): at is number => Number.isFinite(at) && (at as number) >= 0 && (at as number) <= MAX_TIME;

/** The learner messages of a lesson and the concluded problems of a
 *  practice session, in record order. Broken messages are skipped. */
export function studyActivitiesOf(chat: StudyChat): StudyActivity[] {
	return messageActivitiesOf(chat).map(({ messageId: _messageId, ...activity }) => activity);
}

/** The activities of one chat with the keys that `studySummaryOfActivities`
 *  needs to count a message in two versions of a lesson one time. */
export function chatActivitiesOf(chat: StudyChat): ChatActivities {
	const activities: StudyActivity[] = [];
	const keys: string[] = [];
	// One record can have two activities in one message. They stay two.
	const seen = new Map<string, number>();
	for (const { messageId, ...activity } of messageActivitiesOf(chat)) {
		const place = (seen.get(messageId) ?? 0) + 1;
		seen.set(messageId, place);
		activities.push(activity);
		keys.push(`${messageId} ${place}`);
	}
	return { ...(chat.kind ? { kind: chat.kind } : {}), family: chat.conflictOf ?? chat.id, activities, keys };
}

type MessageActivity = StudyActivity & { messageId: string };

function messageActivitiesOf(chat: StudyChat): MessageActivity[] {
	const messages = Array.isArray(chat.messages) ? chat.messages.filter((m) => m != null) : [];
	return chat.kind === "practice" ? concludedProblemsOf(messages) : learnerMessagesOf(messages);
}

function learnerMessagesOf(messages: readonly LhMessage[]): MessageActivity[] {
	const out: MessageActivity[] = [];
	for (const m of messages) {
		if (!validTime(m.timestamp)) continue;
		if (nativeInputCause(m, messages) === "learner") out.push({ messageId: m.id, at: m.timestamp, kind: "lesson", solved: false });
	}
	return out;
}

function concludedProblemsOf(messages: readonly LhMessage[]): MessageActivity[] {
	const clean = new Set<string>();
	for (const m of messages) if (m.role === "toolResult" && !m.isError) clean.add(m.toolCallId);
	const out: MessageActivity[] = [];
	for (const m of messages) {
		if (m.role !== "assistant" || !validTime(m.timestamp) || !Array.isArray(m.content)) continue;
		for (const block of m.content) {
			if (block.type !== "toolCall" || block.name !== PRACTICE_CONCLUDE_TOOL || !clean.has(block.id)) continue;
			const outcome = (block.arguments as { outcome?: unknown } | undefined)?.outcome;
			if (outcome === DISMISSED) continue;
			out.push({ messageId: m.id, at: m.timestamp, kind: "practice", solved: SOLVED_OUTCOMES.has(outcome) });
		}
	}
	return out;
}

// ─── The run ─────────────────────────────────────────────────────────────────

/** The current run on `today`, from the set of study day numbers. */
export function studyRun(studyDays: ReadonlySet<number>, today: number): StudyRun {
	let first = Infinity;
	// A day after today is never the first: the loop below stops at today.
	for (const d of studyDays) if (d < first) first = d;
	let streak = 0;
	let inRun = false;
	let missed = 0;
	let week = Number.NaN;
	for (let d = first; d <= today; d++) {
		const monday = mondayOf(d);
		if (monday !== week) {
			week = monday;
			missed = 0;
		}
		if (studyDays.has(d)) {
			if (!inRun) {
				inRun = true;
				streak = 0;
				missed = 0;
			}
			streak++;
		} else if (inRun && d < today) {
			missed++;
			if (missed > REST_DAYS_PER_WEEK) {
				inRun = false;
				streak = 0;
			}
		}
	}
	return {
		streak,
		restDaysLeft: inRun ? REST_DAYS_PER_WEEK - missed : REST_DAYS_PER_WEEK,
		studiedToday: studyDays.has(today),
	};
}

// ─── The calendar ────────────────────────────────────────────────────────────

/** The calendar shade for a number of study activities in one day. */
export function shadeOf(count: number): 0 | 1 | 2 | 3 {
	if (count >= SHADE_THRESHOLDS[2]) return 3;
	if (count >= SHADE_THRESHOLDS[1]) return 2;
	if (count >= SHADE_THRESHOLDS[0]) return 1;
	return 0;
}

/** Each day of the month of `today`, with its count and shade. */
export function monthCalendar(counts: ReadonlyMap<number, number>, today: number): MonthCalendar {
	const date = dateOfDay(today);
	const [y, m] = date.split("-").map(Number) as [number, number];
	const start = Date.UTC(y, m - 1, 1) / MS_PER_DAY;
	const end = Date.UTC(y, m, 1) / MS_PER_DAY;
	const days: CalendarDay[] = [];
	for (let d = start; d < end; d++) {
		const count = d > today ? 0 : (counts.get(d) ?? 0);
		days.push({ date: dateOfDay(d), count, shade: shadeOf(count), future: d > today });
	}
	return { month: date.slice(0, 7), leadingBlanks: start - mondayOf(start), days };
}

// ─── The summary ─────────────────────────────────────────────────────────────

const zeroCounts = (): StudyCounts => ({ lessonsStarted: 0, practiceSessions: 0, problemsSolved: 0 });

/** The activities of one chat, folded once (a server can cache them per chat). */
export interface ChatActivities {
	/** Absent reads as teach (a lesson). */
	kind?: ChatKind;
	activities: readonly StudyActivity[];
	/** The id of the lesson that all its versions share. The summary counts it one time.
	 *  Absent: the chat is the only version. */
	family?: string;
	/** One key for each activity. The same key in the same family is the same activity. */
	keys?: readonly string[];
}

/** The whole summary for the home screen and the phone's Practice tab. */
export function studySummary(
	chats: readonly StudyChat[],
	options: {
		now: number;
		timeZone: string | null | undefined;
		stepCompletions?: readonly number[] | null;
		/** Called for a chat whose messages cannot be read; the summary skips that chat. */
		onBrokenChat?: (chatId: string, error: unknown) => void;
	},
): StudySummary {
	const folded: ChatActivities[] = [];
	for (const chat of chats) {
		try {
			folded.push(chatActivitiesOf(chat));
		} catch (error) {
			options.onBrokenChat?.(chat.id, error);
		}
	}
	return studySummaryOfActivities(folded, options);
}

/** The whole summary from the activities of each chat. */
export function studySummaryOfActivities(
	chats: readonly ChatActivities[],
	options: {
		now: number;
		timeZone: string | null | undefined;
		/** The time of the first completion of each plan step, from the L1
		 *  ledger replay. Null or absent: the ledger could not be read, so the
		 *  counts leave "steps complete" out. A completion is no study day. */
		stepCompletions?: readonly number[] | null;
	},
): StudySummary {
	const { timeZone, fallback } = resolveTimeZone(options.timeZone);
	const today = localDayOf(options.now, timeZone);
	const weekStart = mondayOf(today);
	// Days after today are skipped before this test.
	const inWeek = (d: number) => d >= weekStart;
	const dayOf = localDayMemo(timeZone);
	const perDay = new Map<number, number>();
	const week = zeroCounts();
	const total = zeroCounts();
	const seen = new Set<string>();
	/** The first study day of each lesson and each practice session. */
	const firstDays = new Map<unknown, { kind: ChatKind | undefined; day: number }>();
	for (const chat of chats) {
		const { kind, family, keys } = chat;
		for (const [i, activity] of chat.activities.entries()) {
			const d = dayOf(activity.at);
			if (d > today) continue;
			if (family !== undefined && keys?.[i] !== undefined) {
				const key = `${family}\n${keys[i]}`;
				if (seen.has(key)) continue;
				seen.add(key);
			}
			perDay.set(d, (perDay.get(d) ?? 0) + 1);
			const known = firstDays.get(family ?? chat);
			firstDays.set(family ?? chat, { kind, day: Math.min(known?.day ?? d, d) });
			if (activity.solved) {
				total.problemsSolved++;
				if (inWeek(d)) week.problemsSolved++;
			}
		}
	}
	for (const { kind, day } of firstDays.values()) {
		const key = kind === "practice" ? "practiceSessions" : "lessonsStarted";
		total[key]++;
		if (inWeek(day)) week[key]++;
	}
	if (options.stepCompletions) {
		week.stepsComplete = 0;
		total.stepsComplete = 0;
		for (const completedAt of options.stepCompletions) {
			const d = dayOf(completedAt);
			if (d > today) continue;
			total.stepsComplete++;
			if (inWeek(d)) week.stepsComplete++;
		}
	}
	const run = studyRun(new Set(perDay.keys()), today);
	return {
		timeZone,
		timeZoneFallback: fallback,
		today: dateOfDay(today),
		streak: run.streak,
		studiedToday: run.studiedToday,
		restDaysLeft: run.restDaysLeft,
		restDaysPerWeek: REST_DAYS_PER_WEEK,
		studyDays: perDay.size,
		calendar: monthCalendar(perDay, today),
		counts: { week, total },
	};
}
