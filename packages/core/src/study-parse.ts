/**
 * The check of a `GET /api/study/summary` body (slice L6) for the desktop,
 * the web app and the phone. A body without the fields that the screens read
 * gives null, so the app shows its error message and never crashes in
 * render. A calendar day that is not valid is dropped. Pure: no DOM, no
 * React, no `node:` import.
 */
import type { CalendarDay, StudyCounts, StudySummary } from "./study-summary.ts";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SHADES: ReadonlySet<unknown> = new Set([0, 1, 2, 3]);

function countsOf(v: unknown): StudyCounts | null {
	if (!isRecord(v) || !isCount(v.lessonsStarted) || !isCount(v.practiceSessions) || !isCount(v.problemsSolved)) return null;
	return { lessonsStarted: v.lessonsStarted, practiceSessions: v.practiceSessions, problemsSolved: v.problemsSolved };
}

function dayOf(v: unknown): CalendarDay | null {
	if (!isRecord(v) || typeof v.date !== "string" || !DATE.test(v.date)) return null;
	if (!isCount(v.count) || typeof v.future !== "boolean" || !SHADES.has(v.shade)) return null;
	return { date: v.date, count: v.count, shade: v.shade as CalendarDay["shade"], future: v.future };
}

/** The checked summary, or null for a body that the screens cannot show. */
export function parseStudySummary(body: unknown): StudySummary | null {
	if (!isRecord(body)) return null;
	const { calendar, counts } = body;
	if (!isRecord(calendar) || !Array.isArray(calendar.days) || typeof calendar.month !== "string" || !isCount(calendar.leadingBlanks)) return null;
	const week = isRecord(counts) ? countsOf(counts.week) : null;
	const total = isRecord(counts) ? countsOf(counts.total) : null;
	if (!week || !total) return null;
	// "Steps complete" is optional (an older server, or a ledger that could not be read): keep it only as a pair.
	const weekSteps = (counts as Record<string, Record<string, unknown>>).week!.stepsComplete;
	const totalSteps = (counts as Record<string, Record<string, unknown>>).total!.stepsComplete;
	if (isCount(weekSteps) && isCount(totalSteps)) {
		week.stepsComplete = weekSteps;
		total.stepsComplete = totalSteps;
	}
	if (!isCount(body.streak) || !isCount(body.restDaysLeft) || typeof body.today !== "string") return null;
	if (typeof body.studiedToday !== "boolean" || typeof body.timeZoneFallback !== "boolean") return null;
	return {
		timeZone: typeof body.timeZone === "string" ? body.timeZone : "UTC",
		timeZoneFallback: body.timeZoneFallback,
		today: body.today,
		streak: body.streak,
		studiedToday: body.studiedToday,
		restDaysLeft: body.restDaysLeft,
		restDaysPerWeek: isCount(body.restDaysPerWeek) ? body.restDaysPerWeek : 2,
		studyDays: isCount(body.studyDays) ? body.studyDays : 0,
		calendar: { month: calendar.month, leadingBlanks: calendar.leadingBlanks, days: calendar.days.flatMap((d) => dayOf(d) ?? []) },
		counts: { week, total },
	};
}
