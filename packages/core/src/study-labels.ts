/**
 * The study summary text of slice L6 that the desktop, the web app and the
 * phone share (docs/practice/PLAN.md 4.9). Calm by design (owner): no loss
 * text, no pressure, no text about a run that ended. Pure: no DOM, no React,
 * no `node:` import. The phone imports this file directly.
 */
import type { CalendarDay, StudyCounts } from "./study-summary.ts";

/** Shown when the request had no valid time zone, so the days use UTC. */
export const TIME_ZONE_FALLBACK_TEXT = "The days use UTC, because the time zone of this device is not known.";

/** Shown with no current run: what makes a study day. */
const WHAT_COUNTS = "A lesson message or a practice problem makes a study day.";

/** The column heads of a Monday-first month grid. */
export const STUDY_WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"] as const;

/** The count rows, in the order of docs/practice/PLAN.md 4.9. */
export const STUDY_COUNT_ROWS: readonly { key: keyof StudyCounts; label: string }[] = [
	{ key: "lessonsStarted", label: "Lessons started" },
	{ key: "stepsComplete", label: "Steps complete" },
	{ key: "practiceSessions", label: "Practice sessions" },
	{ key: "problemsSolved", label: "Problems solved" },
];

export interface StudyCountRow {
	key: keyof StudyCounts;
	label: string;
	week: number;
	total: number;
}

/** The rows to show. A count that the server left out (steps complete,
 *  when the review ledger could not be read) has no row. */
export function studyCountRows(counts: { week: StudyCounts; total: StudyCounts }): StudyCountRow[] {
	const rows: StudyCountRow[] = [];
	for (const { key, label } of STUDY_COUNT_ROWS) {
		const week = counts.week[key];
		const total = counts.total[key];
		if (week !== undefined && total !== undefined) rows.push({ key, label, week, total });
	}
	return rows;
}

const MONTHS = [
	"January", "February", "March", "April", "May", "June",
	"July", "August", "September", "October", "November", "December",
] as const;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The month heading: "2026-12" gives "December 2026". */
export function monthLabel(month: string): string {
	const [year, number] = month.split("-").map(Number) as [number, number];
	return `${MONTHS[number - 1]} ${year}`;
}

/** The headline: the study days in the current run. */
export function studyDaysLabel(streak: number): string {
	return plural(streak, "study day", "study days");
}

/** The rest days that this week still has. */
export function restDaysLabel(left: number): string {
	return left > 0 ? `${plural(left, "rest day", "rest days")} left this week` : "No rest days left this week";
}

/** One calendar cell for a screen reader: "21 December: 3 activities". */
export function calendarDayLabel(day: CalendarDay): string {
	const [, month, date] = day.date.split("-").map(Number) as [number, number, number];
	const name = `${date} ${MONTHS[month - 1]}`;
	if (day.future) return name;
	return `${name}: ${day.count === 0 ? "no study" : plural(day.count, "activity", "activities")}`;
}

/** The lines under the headline. */
export function studyLines(summary: {
	streak: number;
	restDaysLeft: number;
	studiedToday: boolean;
	timeZoneFallback: boolean;
}): string[] {
	const lines = summary.streak > 0 ? [restDaysLabel(summary.restDaysLeft)] : [WHAT_COUNTS];
	if (summary.studiedToday) lines.push("You studied today.");
	if (summary.timeZoneFallback) lines.push(TIME_ZONE_FALLBACK_TEXT);
	return lines;
}
