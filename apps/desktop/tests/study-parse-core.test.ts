import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseStudySummary } from "@orbitutor/core/study-parse";
import { monthLabel } from "@orbitutor/core/study-labels";

// Slice L6: one check of the study summary body for the desktop, the web
// app and the phone. A bad body gives null (the app shows its message); a
// bad calendar day is dropped. Never a crash in render.

const counts = (n: number) => ({ lessonsStarted: n, practiceSessions: n, problemsSolved: n });
const body = (over: Record<string, unknown> = {}) => ({
	timeZone: "Europe/Berlin", timeZoneFallback: false, today: "2026-12-21", streak: 3, studiedToday: true,
	restDaysLeft: 1, restDaysPerWeek: 2, studyDays: 9,
	calendar: { month: "2026-12", leadingBlanks: 1, days: [{ date: "2026-12-01", count: 2, shade: 1, future: false }] },
	counts: { week: counts(1), total: counts(2) },
	...over,
});

describe("parseStudySummary", () => {
	it("keeps a good body", () => {
		assert.deepEqual(parseStudySummary(body()), body());
	});
	it("gives defaults for the optional fields", () => {
		const { timeZone: _t, restDaysPerWeek: _r, studyDays: _s, ...rest } = body();
		const got = parseStudySummary(rest);
		assert.equal(got?.timeZone, "UTC");
		assert.equal(got?.restDaysPerWeek, 2);
		assert.equal(got?.studyDays, 0);
	});
	it("drops a calendar day that is not valid and keeps the others", () => {
		const days = [
			{ date: "2026-12-01", count: 2, shade: 1, future: false },
			{ date: 5 }, null, { count: 1 },
			{ date: "2026-12-02", count: 2, shade: 7, future: false },
			{ date: "2026-12-03", count: -1, shade: 1, future: false },
			{ date: "2026-12-04", count: 1, shade: 1, future: "no" },
			{ date: "12/05/2026", count: 1, shade: 1, future: false },
			{ date: "2026-12-06", count: 1.5, shade: 1, future: false },
			{ date: "x2026-12-07", count: 1, shade: 1, future: false },
			{ date: "2026-12-08x", count: 1, shade: 1, future: false },
			{ date: ["2026-12-09"], count: 1, shade: 1, future: false },
		];
		const got = parseStudySummary(body({ calendar: { month: "2026-12", leadingBlanks: 1, days } }));
		assert.deepEqual(got?.calendar.days, [{ date: "2026-12-01", count: 2, shade: 1, future: false }]);
	});
	it("keeps each shade from 0 to 3", () => {
		const days = [0, 1, 2, 3].map((shade, i) => ({ date: `2026-12-0${i + 1}`, count: shade, shade, future: false }));
		assert.equal(parseStudySummary(body({ calendar: { month: "2026-12", leadingBlanks: 0, days } }))?.calendar.days.length, 4);
	});
	it("refuses a body with a missing or wrong field", () => {
		const bad: Record<string, unknown>[] = [
			{ streak: "3" }, { streak: -1 }, { restDaysLeft: undefined }, { studiedToday: "yes" },
			{ timeZoneFallback: undefined }, { today: 5 },
			{ calendar: null }, { calendar: { month: "2026-12", leadingBlanks: 0 } },
			{ calendar: { leadingBlanks: 0, days: [] } }, { calendar: { month: "2026-12", leadingBlanks: "1", days: [] } },
			{ counts: {} }, { counts: { week: counts(1) } }, { counts: { week: counts(1), total: { lessonsStarted: 1 } } },
			{ counts: { week: { ...counts(1), practiceSessions: null }, total: counts(1) } },
			{ counts: { week: { ...counts(1), problemsSolved: "1" }, total: counts(1) } },
		];
		for (const over of bad) assert.equal(parseStudySummary(body(over)), null, JSON.stringify(over));
		for (const value of [null, undefined, "x", 3, []]) assert.equal(parseStudySummary(value), null);
	});
});

describe("monthLabel", () => {
	it("names the month", () => {
		assert.equal(monthLabel("2026-12"), "December 2026");
		assert.equal(monthLabel("2027-01"), "January 2027");
	});
});

describe("localDayMemo", () => {
	it("gives the same day as localDayOf, across daylight saving changes and odd offsets", async () => {
		const { localDayMemo, localDayOf } = await import("@orbitutor/core/study-summary");
		const zones = ["UTC", "Europe/Berlin", "America/New_York", "America/St_Johns", "Asia/Kathmandu", "Australia/Lord_Howe", "Pacific/Chatham", "Pacific/Kiritimati"];
		// 2 years in steps of 67 min 13 s: the step moves through each part of an hour, so an
		// instant just before and just after each local midnight is checked in each zone.
		const start = Date.UTC(2026, 0, 1);
		for (const zone of zones) {
			const memo = localDayMemo(zone);
			for (let at = start; at < start + 2 * 365 * 86_400_000; at += 67 * 60_000 + 13_000) {
				if (memo(at) !== localDayOf(at, zone)) assert.fail(`${zone} at ${new Date(at).toISOString()}`);
			}
		}
	});
	it("makes one Intl call for each 15-minute block", async (t) => {
		const { localDayMemo } = await import("@orbitutor/core/study-summary");
		const calls = t.mock.method(Intl.DateTimeFormat.prototype, "formatToParts");
		const memo = localDayMemo("Europe/Berlin");
		const start = Date.UTC(2026, 0, 1);
		// 2 instants in each of 4 blocks, each asked twice.
		for (let i = 0; i < 2; i++) for (let b = 0; b < 4; b++) for (const ms of [1_000, 14 * 60_000]) memo(start + b * 15 * 60_000 + ms);
		assert.equal(calls.mock.callCount(), 4);
	});
});
