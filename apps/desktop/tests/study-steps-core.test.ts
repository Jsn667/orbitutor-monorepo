import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { studySummaryOfActivities } from "@orbitutor/core/study-summary";
import { parseStudySummary } from "@orbitutor/core/study-parse";
import { studyCountRows } from "@orbitutor/core/study-labels";

// Slice L6 with the review ledger of slice L1: "Steps complete" counts the
// first completion of each plan step, this week and in total. The server
// gives the completion times from the L1 replay; no second ledger.

const at = (iso: string) => Date.parse(iso);
// Monday 2026-12-21 is the first day of the week. Now is Tuesday 22 at 10:00 UTC.
const now = at("2026-12-22T10:00:00Z");

describe("studySummaryOfActivities: steps complete", () => {
	it("counts each completion in total, and in the week from Monday in the learner's zone", () => {
		const s = studySummaryOfActivities([], {
			now,
			timeZone: "Europe/Berlin",
			// Sunday 23:30 UTC is Monday 00:30 in Berlin: this week. Sunday 22:30 UTC is Sunday 23:30 in Berlin: last week.
			stepCompletions: [at("2026-12-20T23:30:00Z"), at("2026-12-20T22:30:00Z"), at("2026-12-01T09:00:00Z"), at("2026-12-22T09:00:00Z")],
		});
		assert.equal(s.counts.week.stepsComplete, 2);
		assert.equal(s.counts.total.stepsComplete, 4);
	});
	it("does not count a completion after today", () => {
		const s = studySummaryOfActivities([], { now, timeZone: "UTC", stepCompletions: [at("2026-12-23T09:00:00Z"), at("2026-12-22T09:00:00Z")] });
		assert.equal(s.counts.week.stepsComplete, 1);
		assert.equal(s.counts.total.stepsComplete, 1);
	});
	it("gives 0 for an empty ledger", () => {
		const s = studySummaryOfActivities([], { now, timeZone: "UTC", stepCompletions: [] });
		assert.equal(s.counts.week.stepsComplete, 0);
		assert.equal(s.counts.total.stepsComplete, 0);
	});
	it("leaves the count out when the ledger could not be read", () => {
		for (const stepCompletions of [null, undefined]) {
			const s = studySummaryOfActivities([], { now, timeZone: "UTC", stepCompletions });
			assert.equal("stepsComplete" in s.counts.week, false);
			assert.equal("stepsComplete" in s.counts.total, false);
		}
	});
	it("does not make a study day from a completion", () => {
		const s = studySummaryOfActivities([], { now, timeZone: "UTC", stepCompletions: [at("2026-12-22T09:00:00Z")] });
		assert.equal(s.studyDays, 0);
		assert.equal(s.streak, 0);
	});
});

const counts = (n: number, steps?: unknown) => ({ lessonsStarted: n, practiceSessions: n, problemsSolved: n, ...(steps === undefined ? {} : { stepsComplete: steps }) });
const body = (week: unknown, total: unknown) => ({
	timeZoneFallback: false, today: "2026-12-22", streak: 1, studiedToday: true, restDaysLeft: 2,
	calendar: { month: "2026-12", leadingBlanks: 1, days: [] },
	counts: { week, total },
});

describe("parseStudySummary: steps complete", () => {
	it("keeps the count when week and total are both counts", () => {
		const got = parseStudySummary(body(counts(1, 2), counts(1, 5)));
		assert.equal(got?.counts.week.stepsComplete, 2);
		assert.equal(got?.counts.total.stepsComplete, 5);
	});
	it("drops the count, and keeps the body, when it is missing or not valid", () => {
		const cases = [[undefined, undefined], [2, undefined], [undefined, 2], [-1, 2], [2, "5"], [1.5, 2], [null, null]];
		for (const [w, t] of cases) {
			const got = parseStudySummary(body(counts(1, w), counts(1, t)));
			assert.ok(got, JSON.stringify([w, t]));
			assert.equal("stepsComplete" in got.counts.week, false, JSON.stringify([w, t]));
			assert.equal("stepsComplete" in got.counts.total, false, JSON.stringify([w, t]));
		}
	});
});

describe("studyCountRows", () => {
	it("gives the 4 rows in the plan's order when the steps count is there", () => {
		const rows = studyCountRows({ week: counts(1, 2), total: counts(3, 4) } as never);
		assert.deepEqual(rows, [
			{ key: "lessonsStarted", label: "Lessons started", week: 1, total: 3 },
			{ key: "stepsComplete", label: "Steps complete", week: 2, total: 4 },
			{ key: "practiceSessions", label: "Practice sessions", week: 1, total: 3 },
			{ key: "problemsSolved", label: "Problems solved", week: 1, total: 3 },
		]);
	});
	it("leaves out the steps row when the count is not there", () => {
		const rows = studyCountRows({ week: counts(1), total: counts(3) } as never);
		assert.deepEqual(rows.map((r) => r.key), ["lessonsStarted", "practiceSessions", "problemsSolved"]);
	});
	it("leaves out the steps row when only the week or only the total has the count", () => {
		for (const [week, total] of [[counts(1, 2), counts(3)], [counts(1), counts(3, 4)]]) {
			const rows = studyCountRows({ week, total } as never);
			assert.equal(rows.some((r) => r.key === "stepsComplete"), false);
		}
	});
});
