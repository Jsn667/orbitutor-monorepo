import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
	STUDY_COUNT_ROWS,
	STUDY_WEEKDAYS,
	TIME_ZONE_FALLBACK_TEXT,
	calendarDayLabel,
	restDaysLabel,
	studyDaysLabel,
	studyLines,
} from "@orbitutor/core/study-labels";

// The study summary text that the desktop, the web app and the phone share
// (slice L6). Calm: no loss text, no pressure.

const LOSS_WORDS = /lost|lose|broke|break|miss|fail|don't|hurry|last chance|!/i;

describe("study labels", () => {
	it("names the study days in the run", () => {
		assert.equal(studyDaysLabel(0), "0 study days");
		assert.equal(studyDaysLabel(1), "1 study day");
		assert.equal(studyDaysLabel(12), "12 study days");
	});

	it("names the rest days left this week", () => {
		assert.equal(restDaysLabel(2), "2 rest days left this week");
		assert.equal(restDaysLabel(1), "1 rest day left this week");
		assert.equal(restDaysLabel(0), "No rest days left this week");
	});

	it("names one calendar day for a screen reader", () => {
		assert.equal(calendarDayLabel({ date: "2026-12-21", count: 0, shade: 0, future: false }), "21 December: no study");
		assert.equal(calendarDayLabel({ date: "2026-12-01", count: 1, shade: 1, future: false }), "1 December: 1 activity");
		assert.equal(calendarDayLabel({ date: "2026-02-28", count: 7, shade: 2, future: false }), "28 February: 7 activities");
		assert.equal(calendarDayLabel({ date: "2026-12-30", count: 0, shade: 0, future: true }), "30 December");
	});

	it("gives the lines under the headline", () => {
		assert.deepEqual(studyLines({ streak: 3, restDaysLeft: 1, studiedToday: true, timeZoneFallback: false }), [
			"1 rest day left this week",
			"You studied today.",
		]);
		assert.deepEqual(studyLines({ streak: 3, restDaysLeft: 2, studiedToday: false, timeZoneFallback: false }), [
			"2 rest days left this week",
		]);
		// No run: no rest day line, and no text about the old run.
		assert.deepEqual(studyLines({ streak: 0, restDaysLeft: 2, studiedToday: false, timeZoneFallback: false }), [
			"A lesson message or a practice problem makes a study day.",
		]);
		assert.deepEqual(studyLines({ streak: 0, restDaysLeft: 2, studiedToday: false, timeZoneFallback: true }), [
			"A lesson message or a practice problem makes a study day.",
			TIME_ZONE_FALLBACK_TEXT,
		]);
	});

	it("lists the counts in the order of PLAN.md 4.9", () => {
		assert.deepEqual(STUDY_COUNT_ROWS.map((r) => [r.key, r.label]), [
			["lessonsStarted", "Lessons started"],
			["stepsComplete", "Steps complete"],
			["practiceSessions", "Practice sessions"],
			["problemsSolved", "Problems solved"],
		]);
	});

	it("starts the week on Monday", () => {
		assert.deepEqual(STUDY_WEEKDAYS, ["M", "T", "W", "T", "F", "S", "S"]);
	});

	it("never uses loss or pressure words", () => {
		const texts = [
			studyDaysLabel(0), restDaysLabel(0), restDaysLabel(1), TIME_ZONE_FALLBACK_TEXT,
			...studyLines({ streak: 0, restDaysLeft: 0, studiedToday: false, timeZoneFallback: true }),
			...studyLines({ streak: 5, restDaysLeft: 0, studiedToday: true, timeZoneFallback: false }),
		];
		for (const text of texts) assert.doesNotMatch(text, LOSS_WORDS, text);
	});
});
