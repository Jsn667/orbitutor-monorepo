/**
 * The study summary of slice L6 (docs/practice/PLAN.md 4.9) for the top of
 * the Practice tab: `GET /api/study/summary?tz=<IANA>` on the paired
 * computer, through the gateway allow list. The body is checked, so a bad
 * body is a clear error and never a crash. An older computer (no route on
 * its allow list: 403, or no route: 404) asks for an update.
 */
import type { CalendarDay, StudyCounts, StudySummary } from "@orbitutor/core/study-summary";

import { failure } from "./sessions";
import { UserFacingError, userMessage } from "./user-error";

export const STUDY_UPDATE_NEEDED = userMessage(
	"Update OrbiTutor on your computer to see your study days.",
);
export const STUDY_BODY_NOT_VALID = userMessage("The computer sent study days that are not valid.");

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** The IANA time zone name of this phone, or "" (the computer then uses UTC and says so). */
export function deviceTimeZone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
	} catch {
		return "";
	}
}

function countsOf(v: unknown): StudyCounts | null {
	if (
		!isRecord(v) ||
		!isCount(v.lessonsStarted) ||
		!isCount(v.practiceSessions) ||
		!isCount(v.problemsSolved)
	)
		return null;
	return {
		lessonsStarted: v.lessonsStarted,
		practiceSessions: v.practiceSessions,
		problemsSolved: v.problemsSolved,
	};
}

function dayOf(v: unknown): CalendarDay | null {
	if (!isRecord(v) || typeof v.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v.date))
		return null;
	if (!isCount(v.count) || typeof v.future !== "boolean") return null;
	if (v.shade !== 0 && v.shade !== 1 && v.shade !== 2 && v.shade !== 3) return null;
	return { date: v.date, count: v.count, shade: v.shade, future: v.future };
}

/** Check a `GET /api/study/summary` body. A bad calendar day is dropped; a bad body throws. */
export function parseStudySummary(body: unknown): StudySummary {
	const calendar = isRecord(body) ? body.calendar : undefined;
	const counts = isRecord(body) ? body.counts : undefined;
	const week = isRecord(counts) ? countsOf(counts.week) : null;
	const total = isRecord(counts) ? countsOf(counts.total) : null;
	if (
		!isRecord(body) ||
		!isRecord(calendar) ||
		!Array.isArray(calendar.days) ||
		typeof calendar.month !== "string" ||
		!isCount(calendar.leadingBlanks) ||
		!week ||
		!total ||
		!isCount(body.streak) ||
		!isCount(body.restDaysLeft) ||
		typeof body.studiedToday !== "boolean" ||
		typeof body.timeZoneFallback !== "boolean" ||
		typeof body.today !== "string"
	)
		throw new UserFacingError(STUDY_BODY_NOT_VALID);
	return {
		timeZone: typeof body.timeZone === "string" ? body.timeZone : "UTC",
		timeZoneFallback: body.timeZoneFallback,
		today: body.today,
		streak: body.streak,
		studiedToday: body.studiedToday,
		restDaysLeft: body.restDaysLeft,
		restDaysPerWeek: isCount(body.restDaysPerWeek) ? body.restDaysPerWeek : 2,
		studyDays: isCount(body.studyDays) ? body.studyDays : 0,
		calendar: {
			month: calendar.month,
			leadingBlanks: calendar.leadingBlanks,
			days: calendar.days.flatMap((d) => dayOf(d) ?? []),
		},
		counts: { week, total },
	};
}

/** Read the summary in the time zone of this phone. */
export async function readStudySummary(
	fetchImpl: typeof fetch,
	timeZone: string = deviceTimeZone(),
): Promise<StudySummary> {
	const res = await fetchImpl(`/api/study/summary?tz=${encodeURIComponent(timeZone)}`);
	if (res.status === 403 || res.status === 404) throw new UserFacingError(STUDY_UPDATE_NEEDED);
	if (!res.ok) throw await failure(res);
	return parseStudySummary(await res.json());
}
