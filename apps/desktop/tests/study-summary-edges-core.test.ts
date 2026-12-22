import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dayNumberOf, studyActivitiesOf, studyRun, studySummary, type StudyChat } from "@orbitutor/core/study-summary";
import type { LhMessage } from "@orbitutor/core/native-messages";

// Slice L6 (docs/practice/PLAN.md 4.9): the edges of the whole summary.
// - The day boundary and the week boundary in a time zone that is not UTC,
//   also across a daylight saving change.
// - The run rule: the third missed day in one week ends the run, also when
//   the missed days are not consecutive. Today never ends the run.
// - The learner's quiz answers in a lesson are learner messages.

const day = (iso: string) => dayNumberOf(iso);
const days = (...isos: string[]) => new Set(isos.map(day));

const user = (id: string, at: number): LhMessage =>
	({ id, role: "user", content: "hi", timestamp: at }) as unknown as LhMessage;
const lesson = (id: string, ...instants: string[]): StudyChat => ({
	id,
	kind: "teach",
	messages: instants.map((iso, i) => user(`${id}u${i}`, Date.parse(iso))),
});
const quizCall = (callId: string, at: number): LhMessage =>
	({
		id: `a-${callId}`, role: "assistant", content: [{ type: "toolCall", id: callId, name: "quiz", arguments: { question: "2 + 2?" } }],
		api: "x", provider: "x", model: "x", usage: {}, stopReason: "toolUse", timestamp: at,
	}) as unknown as LhMessage;
const quizAnswer = (callId: string, at: number, extra: Record<string, unknown> = {}, isError = false): LhMessage =>
	({
		id: `r-${callId}`, role: "toolResult", toolCallId: callId, toolName: "quiz", content: [], isError, timestamp: at,
		details: { kind: "quiz", questionText: "2 + 2?", dontKnow: false, answers: [], answeredAt: new Date(at).toISOString(), ...extra },
	}) as unknown as LhMessage;

describe("studySummary across a daylight saving change", () => {
	it("puts each message on its local day in the week of the spring change (Berlin, 2026-03-29)", () => {
		// Today is Monday 30 March 2026 at 09:00 CEST (UTC+2). The change was on Sunday 29 March.
		const now = Date.parse("2026-03-30T07:00:00Z");
		const chats = [
			// Saturday 28 March at 23:30 CET (UTC+1). With the offset of today (+2) it would be Sunday.
			lesson("sat", "2026-03-28T22:30:00Z"),
			// Monday 30 March at 00:30 CEST: after midnight, so today.
			lesson("mon", "2026-03-29T22:30:00Z"),
		];
		const s = studySummary(chats, { now, timeZone: "Europe/Berlin" });
		assert.equal(s.today, "2026-03-30");
		assert.equal(s.calendar.month, "2026-03");
		const byDate = new Map(s.calendar.days.map((d) => [d.date, d.count]));
		assert.equal(byDate.get("2026-03-28"), 1);
		assert.equal(byDate.get("2026-03-29"), 0);
		assert.equal(byDate.get("2026-03-30"), 1);
		// Saturday and Monday, with Sunday as 1 rest day of the old week. The new week has 2 rest days.
		assert.equal(s.streak, 2);
		assert.equal(s.studiedToday, true);
		assert.equal(s.restDaysLeft, 2);
		assert.deepEqual(s.counts.week, { lessonsStarted: 1, practiceSessions: 0, problemsSolved: 0 });
		assert.equal(s.counts.total.lessonsStarted, 2);
	});

	it("puts each message on its local day in the week of the autumn change (New York, 2026-11-01)", () => {
		// Today is Monday 2 November 2026 at 10:00 EST (UTC-5). The change was on Sunday 1 November.
		const now = Date.parse("2026-11-02T15:00:00Z");
		const chats = [
			// Saturday 31 October at 00:30 EDT (UTC-4). With the offset of today (-5) it would be Friday.
			lesson("sat", "2026-10-31T04:30:00Z"),
			// Sunday 1 November at 23:30 EST. In UTC this is already Monday.
			lesson("sun", "2026-11-02T04:30:00Z"),
		];
		const s = studySummary(chats, { now, timeZone: "America/New_York" });
		assert.equal(s.today, "2026-11-02");
		assert.equal(s.calendar.month, "2026-11");
		assert.equal(s.calendar.days[0]?.count, 1, "1 November has the Sunday message");
		assert.equal(s.calendar.days[1]?.count, 0, "today has no message yet");
		// Saturday and Sunday make the run; today is not over, so it is not a missed day.
		assert.equal(s.streak, 2);
		assert.equal(s.studiedToday, false);
		assert.equal(s.restDaysLeft, 2);
		assert.equal(s.studyDays, 2);
		// Both lessons started before Monday of this week in New York.
		assert.deepEqual(s.counts.week, { lessonsStarted: 0, practiceSessions: 0, problemsSolved: 0 });
		assert.equal(s.counts.total.lessonsStarted, 2);
	});
});

describe("studySummary: the week boundary at Sunday to Monday midnight in a zone that is not UTC", () => {
	it("keeps a run whose Sunday study is late in the evening in Los Angeles (Monday in UTC)", () => {
		// Monday 14 to Thursday 17 December at noon in Los Angeles (UTC-8). Friday and Saturday are
		// the 2 rest days. Sunday 20 December at 23:30 local is Monday 21 December at 07:30 UTC.
		const chats = [
			lesson("week", "2026-12-14T20:00:00Z", "2026-12-15T20:00:00Z", "2026-12-16T20:00:00Z", "2026-12-17T20:00:00Z"),
			lesson("sunday", "2026-12-21T07:30:00Z"),
		];
		const now = Date.parse("2026-12-21T18:00:00Z"); // Monday 21 December, 10:00 in Los Angeles
		const la = studySummary(chats, { now, timeZone: "America/Los_Angeles" });
		assert.equal(la.today, "2026-12-21");
		assert.equal(la.streak, 5);
		assert.equal(la.studiedToday, false);
		assert.equal(la.restDaysLeft, 2, "Monday starts a new week with 2 rest days");
		assert.deepEqual(la.counts.week, { lessonsStarted: 0, practiceSessions: 0, problemsSolved: 0 });
		// The same messages in UTC: Friday, Saturday and Sunday are missed, so the run ends on Sunday.
		const utc = studySummary(chats, { now, timeZone: "UTC" });
		assert.equal(utc.streak, 1);
		assert.equal(utc.studiedToday, true);
		assert.equal(utc.counts.week.lessonsStarted, 1);
	});

	it("starts the week on the local Monday in a zone ahead of UTC (Tokyo, UTC+9)", () => {
		// Monday 21 December at 00:30 in Tokyo is Sunday 20 December at 15:30 UTC.
		const chats = [lesson("t", "2026-12-20T15:30:00Z")];
		const now = Date.parse("2026-12-21T01:00:00Z"); // Monday 21 December, 10:00 in Tokyo
		const s = studySummary(chats, { now, timeZone: "Asia/Tokyo" });
		assert.equal(s.studiedToday, true);
		assert.equal(s.counts.week.lessonsStarted, 1);
		assert.equal(studySummary(chats, { now, timeZone: "UTC" }).counts.week.lessonsStarted, 0);
	});

	it("shows the month of the local today when UTC is still in the month before", () => {
		// 30 November at 23:30 UTC is 1 December at 00:30 in Berlin.
		const now = Date.parse("2026-11-30T23:30:00Z");
		const s = studySummary([lesson("t", "2026-11-30T23:15:00Z")], { now, timeZone: "Europe/Berlin" });
		assert.equal(s.today, "2026-12-01");
		assert.equal(s.calendar.month, "2026-12");
		assert.equal(s.calendar.leadingBlanks, 1); // 1 December 2026 is a Tuesday
		assert.equal(s.calendar.days.length, 31);
		assert.deepEqual(s.calendar.days[0], { date: "2026-12-01", count: 1, shade: 1, future: false });
		assert.equal(s.calendar.days[1]?.future, true);
	});
});

describe("studyRun: missed days that are not consecutive", () => {
	// 2026-12-14 is a Monday.
	it("ends the run on the third missed day in a week, also with study days between the missed days", () => {
		// Missed: Tuesday 15, Thursday 17 and Saturday 19. The run ends on Saturday; Sunday starts a new run.
		const r = studyRun(days("2026-12-14", "2026-12-16", "2026-12-18", "2026-12-20"), day("2026-12-20"));
		assert.deepEqual(r, { streak: 1, restDaysLeft: 2, studiedToday: true });
	});

	it("keeps the run with 2 missed days that are not consecutive", () => {
		const r = studyRun(days("2026-12-14", "2026-12-16", "2026-12-18", "2026-12-19", "2026-12-20"), day("2026-12-20"));
		assert.deepEqual(r, { streak: 5, restDaysLeft: 0, studiedToday: true });
	});

	it("does not end the run on today, also when today would be the third missed day", () => {
		// Missed: Tuesday 15 and Thursday 17. Today is Friday 18 with no study yet.
		const r = studyRun(days("2026-12-14", "2026-12-16"), day("2026-12-18"));
		assert.deepEqual(r, { streak: 2, restDaysLeft: 0, studiedToday: false });
	});

	it("gives 2 rest days again on Monday when the run used both rest days last week", () => {
		const r = studyRun(days("2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"), day("2026-12-21"));
		assert.deepEqual(r, { streak: 5, restDaysLeft: 2, studiedToday: false });
	});
});

describe("studyActivitiesOf: quiz answers in a lesson", () => {
	it("counts the learner's quiz answer as a learner message", () => {
		const chat: StudyChat = { id: "t", kind: "teach", messages: [quizCall("q1", 100), quizAnswer("q1", 150)] };
		assert.deepEqual(studyActivitiesOf(chat), [{ at: 150, kind: "lesson", solved: false }]);
	});

	it("does not count a dismissed quiz, an errored quiz result or an answer with no quiz call", () => {
		const chat: StudyChat = {
			id: "t",
			kind: "teach",
			messages: [
				quizCall("q1", 100), quizAnswer("q1", 110, { dismissed: true }),
				quizCall("q2", 200), quizAnswer("q2", 210, {}, true),
				quizAnswer("q3", 310),
			],
		};
		assert.deepEqual(studyActivitiesOf(chat), []);
	});

	it("makes a study day and a started lesson from a lesson with only a quiz answer", () => {
		const now = Date.parse("2026-12-21T10:00:00Z");
		const at = Date.parse("2026-12-21T09:00:00Z");
		const s = studySummary([{ id: "t", kind: "teach", messages: [quizCall("q1", at - 60_000), quizAnswer("q1", at)] }], { now, timeZone: "UTC" });
		assert.equal(s.studiedToday, true);
		assert.equal(s.streak, 1);
		assert.equal(s.counts.week.lessonsStarted, 1);
	});
});

describe("studyActivitiesOf: only tool calls conclude a problem", () => {
	it("does not count a block that has the conclude name but is not a tool call", () => {
		const fake = {
			id: "a1", role: "assistant", content: [{ type: "text", text: "x", id: "c1", name: "conclude", arguments: { outcome: "solved" } }],
			api: "x", provider: "x", model: "x", usage: {}, stopReason: "stop", timestamp: 100,
		} as unknown as LhMessage;
		const done = { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "conclude", content: [], isError: false, timestamp: 101 } as unknown as LhMessage;
		assert.deepEqual(studyActivitiesOf({ id: "p", kind: "practice", messages: [fake, done] }), []);
	});
});
