import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { StudySummary } from "@orbitutor/core";
import {
	STUDY_SUMMARY_ERROR,
	StudySummaryPanel,
	StudySummaryPill,
	readStudySummary,
	studySummaryUrl,
} from "../src/components/study-summary.tsx";

// Slice L6 on the desktop and the web home screen: a quiet pill in the
// header with the study days; its panel has the month calendar, the rest
// days and the counts. No loss text.

const summary = (over: Partial<StudySummary> = {}): StudySummary => ({
	timeZone: "Europe/Berlin",
	timeZoneFallback: false,
	today: "2026-12-21",
	streak: 3,
	studiedToday: true,
	restDaysLeft: 1,
	restDaysPerWeek: 2,
	studyDays: 9,
	calendar: {
		month: "2026-12",
		leadingBlanks: 1,
		days: Array.from({ length: 31 }, (_, i) => {
			const date = `2026-12-${String(i + 1).padStart(2, "0")}`;
			const count = i === 0 ? 3 : i === 19 ? 20 : 0;
			return { date, count, shade: (count >= 15 ? 3 : count > 0 ? 1 : 0) as 0 | 1 | 3, future: i > 20 };
		}),
	},
	counts: {
		week: { lessonsStarted: 1, practiceSessions: 2, problemsSolved: 3 },
		total: { lessonsStarted: 4, practiceSessions: 5, problemsSolved: 6 },
	},
	...over,
});
const doc = (node: React.ReactNode) => parseHTML(`<html><body>${renderToStaticMarkup(node)}</body></html>`).document;

describe("study summary pill", () => {
	it("shows the study days of the run", () => {
		const d = doc(<StudySummaryPill state={{ status: "ready", summary: summary() }} open={false} onToggle={() => {}} />);
		assert.equal(d.querySelector('[data-testid="study-summary-pill"]')?.textContent, "3 study days");
	});
	it("shows only the number on a narrow home screen, and keeps the full name for a screen reader", () => {
		const d = doc(<StudySummaryPill state={{ status: "ready", summary: summary() }} open={false} onToggle={() => {}} />);
		const number = d.querySelector('[data-testid="study-summary-number"]');
		assert.equal(number?.textContent, "3");
		assert.match(number?.getAttribute("class") ?? "", /\bhidden\b.*group-data-short\/home:inline/);
		assert.match(d.querySelector('[data-testid="study-summary-pill"]')?.getAttribute("class") ?? "", /group-data-short\/home:hidden/);
		assert.equal(d.querySelector("button")?.getAttribute("aria-label"), "3 study days");
	});
	it("shows a neutral name while it loads and after an error", () => {
		for (const state of [{ status: "loading" }, { status: "error" }] as const) {
			const d = doc(<StudySummaryPill state={state} open={false} onToggle={() => {}} />);
			assert.equal(d.querySelector('[data-testid="study-summary-pill"]')?.textContent, "Study days");
		}
	});
});

describe("study summary panel", () => {
	it("shows the headline, the rest days, the calendar and the counts", () => {
		const d = doc(<StudySummaryPanel state={{ status: "ready", summary: summary() }} onRetry={() => {}} />);
		assert.equal(d.querySelector('[data-testid="study-streak"]')?.textContent, "3 study days");
		const lines = [...d.querySelectorAll('[data-testid="study-line"]')].map((n) => n.textContent);
		assert.deepEqual(lines, ["1 rest day left this week", "You studied today."]);
		const cells = d.querySelectorAll('[data-testid="study-day"]');
		assert.equal(cells.length, 31);
		assert.equal(d.querySelectorAll('[data-testid="study-blank"]').length, 1);
		assert.equal(cells[0]!.getAttribute("data-shade"), "1");
		assert.equal(cells[0]!.getAttribute("aria-label"), "1 December: 3 activities");
		assert.equal(cells[19]!.getAttribute("data-shade"), "3");
		assert.equal(cells[25]!.getAttribute("data-future"), "true");
		const rows = [...d.querySelectorAll('[data-testid="study-count"]')].map((r) => [...r.querySelectorAll("td,th")].map((c) => c.textContent));
		assert.deepEqual(rows, [
			["Lessons started", "1", "4"],
			["Practice sessions", "2", "5"],
			["Problems solved", "3", "6"],
		]);
		assert.equal(d.querySelector('[data-testid="study-month"]')?.textContent, "December 2026");
	});
	it("shows the steps complete row from the review ledger, and none when the server leaves the count out", () => {
		const counts = {
			week: { lessonsStarted: 1, stepsComplete: 7, practiceSessions: 2, problemsSolved: 3 },
			total: { lessonsStarted: 4, stepsComplete: 8, practiceSessions: 5, problemsSolved: 6 },
		};
		const d = doc(<StudySummaryPanel state={{ status: "ready", summary: summary({ counts }) }} onRetry={() => {}} />);
		const rows = [...d.querySelectorAll('[data-testid="study-count"]')].map((r) => [...r.querySelectorAll("td,th")].map((c) => c.textContent));
		assert.deepEqual(rows[1], ["Steps complete", "7", "8"]);
		assert.equal(rows.length, 4);
		const without = doc(<StudySummaryPanel state={{ status: "ready", summary: summary() }} onRetry={() => {}} />);
		assert.equal(without.body.textContent?.includes("Steps complete"), false);
	});

	it("says that the days use UTC when the time zone was not known", () => {
		const d = doc(<StudySummaryPanel state={{ status: "ready", summary: summary({ timeZoneFallback: true, timeZone: "UTC" }) }} onRetry={() => {}} />);
		const lines = [...d.querySelectorAll('[data-testid="study-line"]')].map((n) => n.textContent);
		assert.ok(lines.includes("The days use UTC, because the time zone of this device is not known."));
	});

	it("shows a calm message with no study yet", () => {
		const empty = summary({ streak: 0, studiedToday: false, restDaysLeft: 2, studyDays: 0 });
		const d = doc(<StudySummaryPanel state={{ status: "ready", summary: empty }} onRetry={() => {}} />);
		assert.equal(d.querySelector('[data-testid="study-streak"]')?.textContent, "0 study days");
		const lines = [...d.querySelectorAll('[data-testid="study-line"]')].map((n) => n.textContent);
		assert.deepEqual(lines, ["A lesson message or a practice problem makes a study day."]);
	});

	it("shows a clear message and Try again after an error", () => {
		const d = doc(<StudySummaryPanel state={{ status: "error" }} onRetry={() => {}} />);
		assert.equal(d.querySelector('[role="alert"]')?.textContent, STUDY_SUMMARY_ERROR);
		assert.equal(d.querySelector('[data-testid="study-retry"]')?.textContent, "Try again");
	});

	it("shows Loading while it loads", () => {
		const d = doc(<StudySummaryPanel state={{ status: "loading" }} onRetry={() => {}} />);
		assert.equal(d.querySelector('[data-testid="study-loading"]')?.textContent, "Loading…");
	});
});

describe("readStudySummary", () => {
	it("sends the time zone of this device", () => {
		assert.equal(studySummaryUrl("Europe/Berlin"), "/api/study/summary?tz=Europe%2FBerlin");
		assert.equal(studySummaryUrl(""), "/api/study/summary?tz=");
	});
	it("gives the body of a good answer", async () => {
		const body = summary();
		const urls: string[] = [];
		const got = await readStudySummary(async (url) => {
			urls.push(String(url));
			return Response.json(body);
		}, "Asia/Tokyo");
		assert.deepEqual(got, body);
		assert.deepEqual(urls, ["/api/study/summary?tz=Asia%2FTokyo"]);
	});
	it("throws on a refusal", async () => {
		await assert.rejects(readStudySummary(async () => Response.json({ error: "no" }, { status: 500 }), "UTC"));
	});
	it("throws on a body that is not a summary", async () => {
		await assert.rejects(readStudySummary(async () => Response.json({ streak: "x" }), "UTC"));
	});
	it("throws on a body with no month or no counts, so the panel shows the error and does not crash", async () => {
		const base = { streak: 1, restDaysLeft: 2, studiedToday: true, timeZoneFallback: false, today: "2026-12-21" };
		const counts = { week: { lessonsStarted: 0, practiceSessions: 0, problemsSolved: 0 }, total: { lessonsStarted: 0, practiceSessions: 0, problemsSolved: 0 } };
		for (const body of [
			{ ...base, calendar: { days: [], leadingBlanks: 0 }, counts },
			{ ...base, calendar: { month: "2026-12", leadingBlanks: 0, days: [] }, counts: {} },
			{ ...base, calendar: { month: "2026-12", leadingBlanks: 0, days: [] }, counts: { week: counts.week, total: { lessonsStarted: 0 } } },
		]) {
			await assert.rejects(readStudySummary(async () => Response.json(body), "UTC"));
		}
	});
});
