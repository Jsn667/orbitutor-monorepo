import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
	REST_DAYS_PER_WEEK,
	cachedTimeZoneCount,
	dayNumberOf,
	dateOfDay,
	localDayOf,
	monthCalendar,
	resolveTimeZone,
	shadeOf,
	studyActivitiesOf,
	studyRun,
	studySummary,
	type StudyChat,
} from "@orbitutor/core/study-summary";
import type { LhMessage } from "@orbitutor/core/native-messages";

// Slice L6 (docs/practice/PLAN.md 4.9): study days in the learner's time
// zone, the run with 2 rest days each Monday-to-Sunday week, the month
// calendar in 4 shades and the counts.

const day = (iso: string) => dayNumberOf(iso);
const days = (...isos: string[]) => new Set(isos.map(day));

const user = (id: string, at: number): LhMessage =>
	({ id, role: "user", content: "hi", timestamp: at }) as unknown as LhMessage;
const assistantCall = (id: string, at: number, callId: string, name: string, args: Record<string, unknown>): LhMessage =>
	({
		id, role: "assistant", content: [{ type: "toolCall", id: callId, name, arguments: args }],
		api: "x", provider: "x", model: "x", usage: {}, stopReason: "toolUse", timestamp: at,
	}) as unknown as LhMessage;
const result = (id: string, at: number, callId: string, toolName: string, isError = false): LhMessage =>
	({ id, role: "toolResult", toolCallId: callId, toolName, content: [], isError, timestamp: at }) as unknown as LhMessage;
const conclude = (n: number, at: number, outcome: string, isError = false): LhMessage[] => [
	assistantCall(`a${n}`, at, `c${n}`, "conclude", { outcome }),
	result(`r${n}`, at + 1, `c${n}`, "conclude", isError),
];

const UTC_NOON = (iso: string) => Date.parse(`${iso}T12:00:00Z`);

describe("resolveTimeZone", () => {
	it("keeps a valid IANA name", () => {
		assert.deepEqual(resolveTimeZone("Europe/Berlin"), { timeZone: "Europe/Berlin", fallback: false });
	});
	it("falls back to UTC for a name that is not valid, and says so", () => {
		assert.deepEqual(resolveTimeZone("Mars/Olympus"), { timeZone: "UTC", fallback: true });
	});
	it("falls back to UTC for a missing or empty name", () => {
		assert.deepEqual(resolveTimeZone(undefined), { timeZone: "UTC", fallback: true });
		assert.deepEqual(resolveTimeZone(null), { timeZone: "UTC", fallback: true });
		assert.deepEqual(resolveTimeZone(""), { timeZone: "UTC", fallback: true });
	});
	it("falls back for a name that is too long", () => {
		assert.deepEqual(resolveTimeZone(`Europe/${"x".repeat(200)}`), { timeZone: "UTC", fallback: true });
	});
	it("gives the canonical name for a name in other letter case", () => {
		assert.deepEqual(resolveTimeZone("europe/BERLIN"), { timeZone: "Europe/Berlin", fallback: false });
	});
	it("does not grow the formatter cache for case variants of one name", () => {
		resolveTimeZone("Asia/Tokyo");
		const before = cachedTimeZoneCount();
		assert.ok(before >= 1, "a valid name fills the cache");
		for (const name of ["asia/tokyo", "ASIA/TOKYO", "Asia/TOKYO", "aSiA/tOkYo"]) resolveTimeZone(name);
		assert.equal(cachedTimeZoneCount(), before);
	});
	it("keeps UTC itself without a fallback flag", () => {
		assert.deepEqual(resolveTimeZone("UTC"), { timeZone: "UTC", fallback: false });
	});
});

describe("localDayOf: the day boundary", () => {
	it("puts one instant on different days in different time zones", () => {
		const at = Date.parse("2026-12-21T23:30:00Z");
		assert.equal(dateOfDay(localDayOf(at, "UTC")), "2026-12-21");
		assert.equal(dateOfDay(localDayOf(at, "Europe/Berlin")), "2026-12-22");
		assert.equal(dateOfDay(localDayOf(at, "America/Los_Angeles")), "2026-12-21");
		assert.equal(dateOfDay(localDayOf(Date.parse("2026-12-22T07:30:00Z"), "America/Los_Angeles")), "2026-12-21");
	});
	it("uses the exact midnight", () => {
		assert.equal(dateOfDay(localDayOf(Date.parse("2026-12-21T22:59:59.999Z"), "Europe/Berlin")), "2026-12-21");
		assert.equal(dateOfDay(localDayOf(Date.parse("2026-12-21T23:00:00.000Z"), "Europe/Berlin")), "2026-12-22");
	});
	it("handles the spring daylight saving change (Berlin, 2026-03-29)", () => {
		// 23:00 local on 28 March is 22:00Z; after the change, 00:30 local on 30 March is 22:30Z on 29 March.
		assert.equal(dateOfDay(localDayOf(Date.parse("2026-03-28T22:59:00Z"), "Europe/Berlin")), "2026-03-28");
		assert.equal(dateOfDay(localDayOf(Date.parse("2026-03-28T23:00:00Z"), "Europe/Berlin")), "2026-03-29");
		assert.equal(dateOfDay(localDayOf(Date.parse("2026-03-29T21:59:00Z"), "Europe/Berlin")), "2026-03-29");
		assert.equal(dateOfDay(localDayOf(Date.parse("2026-03-29T22:00:00Z"), "Europe/Berlin")), "2026-03-30");
	});
	it("handles the autumn daylight saving change (New York, 2026-11-01)", () => {
		assert.equal(dateOfDay(localDayOf(Date.parse("2026-11-01T03:59:00Z"), "America/New_York")), "2026-10-31");
		assert.equal(dateOfDay(localDayOf(Date.parse("2026-11-01T04:00:00Z"), "America/New_York")), "2026-11-01");
		assert.equal(dateOfDay(localDayOf(Date.parse("2026-11-02T04:59:00Z"), "America/New_York")), "2026-11-01");
		assert.equal(dateOfDay(localDayOf(Date.parse("2026-11-02T05:00:00Z"), "America/New_York")), "2026-11-02");
	});
	it("handles a half-hour time zone", () => {
		assert.equal(dateOfDay(localDayOf(Date.parse("2026-12-21T18:29:00Z"), "Asia/Kolkata")), "2026-12-21");
		assert.equal(dateOfDay(localDayOf(Date.parse("2026-12-21T18:30:00Z"), "Asia/Kolkata")), "2026-12-22");
	});
	it("counts the days in whole steps", () => {
		assert.equal(day("2026-12-22") - day("2026-12-21"), 1);
		assert.equal(day("2026-03-30") - day("2026-03-29"), 1);
		assert.equal(day("1970-01-01"), 0);
		assert.equal(dateOfDay(day("2028-02-29")), "2028-02-29");
	});
});

describe("studyRun: 2 rest days each week", () => {
	// 2026-12-14 is a Monday; 2026-12-21 is the next Monday.
	it("is 0 with no study days, with all rest days left", () => {
		assert.deepEqual(studyRun(new Set(), day("2026-12-21")), { streak: 0, restDaysLeft: REST_DAYS_PER_WEEK, studiedToday: false });
	});
	it("counts consecutive study days", () => {
		const r = studyRun(days("2026-12-14", "2026-12-15", "2026-12-16"), day("2026-12-16"));
		assert.deepEqual(r, { streak: 3, restDaysLeft: 2, studiedToday: true });
	});
	it("does not end the run on today before today is over", () => {
		const r = studyRun(days("2026-12-14", "2026-12-15"), day("2026-12-16"));
		assert.deepEqual(r, { streak: 2, restDaysLeft: 2, studiedToday: false });
	});
	it("uses a rest day for a missed day and keeps the run", () => {
		const r = studyRun(days("2026-12-14", "2026-12-16"), day("2026-12-16"));
		assert.deepEqual(r, { streak: 2, restDaysLeft: 1, studiedToday: true });
	});
	it("keeps the run after two missed days in one week", () => {
		const r = studyRun(days("2026-12-14", "2026-12-17"), day("2026-12-17"));
		assert.deepEqual(r, { streak: 2, restDaysLeft: 0, studiedToday: true });
	});
	it("ends the run on the third missed day in one week", () => {
		const r = studyRun(days("2026-12-14", "2026-12-18"), day("2026-12-18"));
		assert.deepEqual(r, { streak: 1, restDaysLeft: 2, studiedToday: true });
	});
	it("shows 0 after the run ended and before the next study day", () => {
		const r = studyRun(days("2026-12-14"), day("2026-12-18"));
		assert.deepEqual(r, { streak: 0, restDaysLeft: 2, studiedToday: false });
	});
	it("keeps the run with 2 missed days that stay before today", () => {
		const r = studyRun(days("2026-12-14"), day("2026-12-17"));
		assert.deepEqual(r, { streak: 1, restDaysLeft: 0, studiedToday: false });
	});
	it("gives each new week 2 new rest days", () => {
		// Missed Sat 19 and Sun 20 (week 1), missed Mon 21 and Tue 22 (week 2): 4 missed days, never 3 in one week.
		const r = studyRun(days("2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-23"), day("2026-12-23"));
		assert.deepEqual(r, { streak: 6, restDaysLeft: 0, studiedToday: true });
	});
	it("ends the run on Sunday when Sunday is the third missed day", () => {
		const r = studyRun(days("2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-21"), day("2026-12-21"));
		assert.deepEqual(r, { streak: 1, restDaysLeft: 2, studiedToday: true });
	});
	it("counts only the missed days inside the run for the week of a new run", () => {
		// Mon to Wed missed before the first study day; the run starts on Thursday with 2 rest days.
		const r = studyRun(days("2026-12-17", "2026-12-20"), day("2026-12-20"));
		assert.deepEqual(r, { streak: 2, restDaysLeft: 0, studiedToday: true });
	});
	it("starts a new run in the same week after a run ended", () => {
		// Run 1: Mon 14. Missed Tue, Wed, Thu: run ends on Thu. Run 2 starts Fri 18, Sat missed.
		const r = studyRun(days("2026-12-14", "2026-12-18"), day("2026-12-20"));
		assert.deepEqual(r, { streak: 1, restDaysLeft: 1, studiedToday: false });
	});
	it("ignores study days after today (a clock in the future)", () => {
		const r = studyRun(days("2026-12-14", "2026-12-30"), day("2026-12-15"));
		assert.deepEqual(r, { streak: 1, restDaysLeft: 2, studiedToday: false });
	});
	it("counts a long run across many weeks", () => {
		const all = new Set<number>();
		for (let d = day("2026-01-05"); d <= day("2026-12-21"); d++) if ((d - day("2026-01-05")) % 7 < 5) all.add(d);
		const r = studyRun(all, day("2026-12-21"));
		assert.equal(r.streak, all.size);
		assert.equal(r.restDaysLeft, 2);
	});
});

describe("shadeOf", () => {
	it("gives 4 shades", () => {
		assert.equal(shadeOf(0), 0);
		assert.equal(shadeOf(1), 1);
		assert.equal(shadeOf(4), 1);
		assert.equal(shadeOf(5), 2);
		assert.equal(shadeOf(14), 2);
		assert.equal(shadeOf(15), 3);
		assert.equal(shadeOf(400), 3);
	});
});

describe("monthCalendar", () => {
	it("lists each day of the month of today with its count and shade", () => {
		const counts = new Map([[day("2026-12-01"), 3], [day("2026-12-20"), 20], [day("2026-11-30"), 9]]);
		const cal = monthCalendar(counts, day("2026-12-21"));
		assert.equal(cal.month, "2026-12");
		assert.equal(cal.days.length, 31);
		assert.deepEqual(cal.days[0], { date: "2026-12-01", count: 3, shade: 1, future: false });
		assert.deepEqual(cal.days[19], { date: "2026-12-20", count: 20, shade: 3, future: false });
		assert.deepEqual(cal.days[20], { date: "2026-12-21", count: 0, shade: 0, future: false });
		assert.deepEqual(cal.days[21], { date: "2026-12-22", count: 0, shade: 0, future: true });
		assert.deepEqual(cal.days[30], { date: "2026-12-31", count: 0, shade: 0, future: true });
	});
	it("gives the blanks before the 1st for a Monday-first grid", () => {
		assert.equal(monthCalendar(new Map(), day("2026-12-21")).leadingBlanks, 1); // 1 Dec 2026 is a Tuesday
		assert.equal(monthCalendar(new Map(), day("2026-11-05")).leadingBlanks, 6); // 1 Nov 2026 is a Sunday
		assert.equal(monthCalendar(new Map(), day("2027-02-10")).leadingBlanks, 0); // 1 Feb 2027 is a Monday
	});
	it("shows no count on a day after today", () => {
		const cal = monthCalendar(new Map([[day("2026-12-25"), 4]]), day("2026-12-21"));
		assert.deepEqual(cal.days[24], { date: "2026-12-25", count: 0, shade: 0, future: true });
	});
	it("knows the length of February in a leap year", () => {
		assert.equal(monthCalendar(new Map(), day("2028-02-10")).days.length, 29);
		assert.equal(monthCalendar(new Map(), day("2027-02-10")).days.length, 28);
	});
});

describe("studyActivitiesOf", () => {
	it("takes each learner message of a lesson", () => {
		const chat: StudyChat = { id: "t", kind: "teach", messages: [user("u1", 10), user("u2", 20)] };
		assert.deepEqual(studyActivitiesOf(chat), [
			{ at: 10, kind: "lesson", solved: false },
			{ at: 20, kind: "lesson", solved: false },
		]);
	});
	it("does not count the tutor's messages", () => {
		const chat: StudyChat = { id: "t", messages: [assistantCall("a", 10, "q", "teach", {})] };
		assert.deepEqual(studyActivitiesOf(chat), []);
	});
	it("reads an absent kind as a lesson", () => {
		assert.equal(studyActivitiesOf({ id: "t", messages: [user("u", 5)] })[0]?.kind, "lesson");
	});
	it("takes each concluded problem of a practice session, and marks the solved ones", () => {
		const chat: StudyChat = {
			id: "p", kind: "practice",
			messages: [
				...conclude(1, 100, "solved"),
				...conclude(2, 200, "solvedWithHints"),
				...conclude(3, 300, "movedOn"),
				...conclude(4, 400, "surrendered"),
			],
		};
		assert.deepEqual(studyActivitiesOf(chat), [
			{ at: 100, kind: "practice", solved: true },
			{ at: 200, kind: "practice", solved: true },
			{ at: 300, kind: "practice", solved: false },
			{ at: 400, kind: "practice", solved: false },
		]);
	});
	it("skips a dismissed problem, an errored conclude and a conclude with no result", () => {
		const chat: StudyChat = {
			id: "p", kind: "practice",
			messages: [
				...conclude(1, 100, "dismissed"),
				...conclude(2, 200, "solved", true),
				assistantCall("a3", 300, "c3", "conclude", { outcome: "solved" }),
			],
		};
		assert.deepEqual(studyActivitiesOf(chat), []);
	});
	it("does not count learner messages in a practice session", () => {
		const chat: StudyChat = { id: "p", kind: "practice", messages: [user("u", 10)] };
		assert.deepEqual(studyActivitiesOf(chat), []);
	});
	it("skips a message with a missing or broken timestamp", () => {
		const chat: StudyChat = {
			id: "t",
			messages: [
				user("u1", Number.NaN),
				{ id: "u2", role: "user", content: "x" } as unknown as LhMessage,
				user("u3", -1),
				user("u4", 50),
			],
		};
		assert.deepEqual(studyActivitiesOf(chat), [{ at: 50, kind: "lesson", solved: false }]);
	});
	it("skips a time after the largest valid date, and the summary still works", () => {
		const chat: StudyChat = { id: "t", messages: [user("u1", 8.64e15 + 1), user("u2", 8.64e15)] };
		assert.deepEqual(studyActivitiesOf(chat), [{ at: 8.64e15, kind: "lesson", solved: false }]);
		assert.equal(studySummary([{ id: "t", messages: [user("u1", 9e15)] }], { now: Date.parse("2026-12-21T10:00:00Z"), timeZone: "UTC" }).studyDays, 0);
	});
	it("counts the time 0 and skips a time that is a string", () => {
		const chat: StudyChat = { id: "t", messages: [user("u1", 0), user("u2", "50" as unknown as number)] };
		assert.deepEqual(studyActivitiesOf(chat), [{ at: 0, kind: "lesson", solved: false }]);
	});
	it("skips a concluded problem with a broken time", () => {
		const chat: StudyChat = { id: "p", kind: "practice", messages: [...conclude(1, Number.NaN, "solved"), ...conclude(2, 9, "solved")] };
		assert.deepEqual(studyActivitiesOf(chat), [{ at: 9, kind: "practice", solved: true }]);
	});
	it("does not count a posed problem that has no conclusion", () => {
		const chat: StudyChat = {
			id: "p", kind: "practice",
			messages: [assistantCall("a1", 10, "p1", "problem", { statement: "x" }), result("r1", 11, "p1", "problem")],
		};
		assert.deepEqual(studyActivitiesOf(chat), []);
	});
	it("counts a conclude with no arguments as a problem that is not solved", () => {
		const call = { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "conclude" }], timestamp: 10 };
		const chat: StudyChat = { id: "p", kind: "practice", messages: [call as unknown as LhMessage, result("r1", 11, "c1", "conclude")] };
		assert.deepEqual(studyActivitiesOf(chat), [{ at: 10, kind: "practice", solved: false }]);
	});
	it("needs a real tool result: another message with the call id does not conclude the problem", () => {
		const fake = { id: "u", role: "user", toolCallId: "c1", content: "x", timestamp: 11 } as unknown as LhMessage;
		const chat: StudyChat = { id: "p", kind: "practice", messages: [assistantCall("a1", 10, "c1", "conclude", { outcome: "solved" }), fake] };
		assert.deepEqual(studyActivitiesOf(chat), []);
	});
	it("counts only the tutor's conclude calls, not a call in a learner message", () => {
		const learner = { id: "u", role: "user", content: [{ type: "toolCall", id: "c1", name: "conclude", arguments: { outcome: "solved" } }], timestamp: 10 };
		const chat: StudyChat = { id: "p", kind: "practice", messages: [learner as unknown as LhMessage, result("r1", 11, "c1", "conclude")] };
		assert.deepEqual(studyActivitiesOf(chat), []);
	});
	it("skips a broken message without a role", () => {
		const chat: StudyChat = { id: "t", messages: [null as unknown as LhMessage, user("u", 7)] };
		assert.deepEqual(studyActivitiesOf(chat), [{ at: 7, kind: "lesson", solved: false }]);
	});
});

describe("studySummary", () => {
	const NOW = Date.parse("2026-12-21T10:00:00Z"); // Monday
	const teach = (id: string, ...isos: string[]): StudyChat => ({ id, kind: "teach", messages: isos.map((iso, i) => user(`${id}u${i}`, UTC_NOON(iso))) });
	const practice = (id: string, ...entries: [string, string][]): StudyChat => ({
		id, kind: "practice", messages: entries.flatMap(([iso, outcome], i) => conclude(i, UTC_NOON(iso), outcome)),
	});

	it("is empty and calm with no chats", () => {
		const s = studySummary([], { now: NOW, timeZone: "UTC" });
		assert.equal(s.streak, 0);
		assert.equal(s.studiedToday, false);
		assert.equal(s.restDaysLeft, 2);
		assert.equal(s.restDaysPerWeek, 2);
		assert.equal(s.today, "2026-12-21");
		assert.equal(s.timeZone, "UTC");
		assert.equal(s.timeZoneFallback, false);
		assert.equal(s.studyDays, 0);
		assert.deepEqual(s.counts, {
			week: { lessonsStarted: 0, practiceSessions: 0, problemsSolved: 0 },
			total: { lessonsStarted: 0, practiceSessions: 0, problemsSolved: 0 },
		});
		assert.equal(s.calendar.days.every((d) => d.count === 0), true);
	});

	it("gives the streak, the calendar and the counts", () => {
		const chats = [
			teach("t1", "2026-12-10", "2026-12-18", "2026-12-18"),
			teach("t2", "2026-12-21"),
			practice("p1", ["2026-12-19", "solved"], ["2026-12-19", "movedOn"], ["2026-12-21", "solvedWithHints"]),
			practice("p2", ["2026-12-01", "dismissed"]),
		];
		const s = studySummary(chats, { now: NOW, timeZone: "UTC" });
		// Study days: 10, 18, 19, 21 Dec. Week of 14 Dec: run starts 18 (Fri), 19 Sat, Sun 20 missed (1 rest day).
		assert.equal(s.streak, 3);
		assert.equal(s.studiedToday, true);
		assert.equal(s.restDaysLeft, 2);
		assert.equal(s.studyDays, 4);
		assert.equal(s.calendar.days[17]?.count, 2);
		assert.equal(s.calendar.days[18]?.count, 2);
		assert.equal(s.calendar.days[20]?.count, 2);
		assert.equal(s.calendar.days[0]?.count, 0); // the dismissed problem is no study
		assert.deepEqual(s.counts, {
			week: { lessonsStarted: 1, practiceSessions: 0, problemsSolved: 1 },
			total: { lessonsStarted: 2, practiceSessions: 1, problemsSolved: 2 },
		});
	});

	it("dates a lesson or a session by its first activity", () => {
		const chats = [teach("t1", "2026-12-14", "2026-12-21"), practice("p1", ["2026-12-13", "solved"], ["2026-12-21", "solved"])];
		const s = studySummary(chats, { now: NOW, timeZone: "UTC" });
		assert.deepEqual(s.counts.week, { lessonsStarted: 0, practiceSessions: 0, problemsSolved: 1 });
		assert.deepEqual(s.counts.total, { lessonsStarted: 1, practiceSessions: 1, problemsSolved: 2 });
	});

	it("counts this week from Monday in the learner's time zone", () => {
		// 2026-12-20T23:30Z is Sunday in UTC and Monday 21 Dec in Berlin.
		const chats: StudyChat[] = [{ id: "t", kind: "teach", messages: [user("u", Date.parse("2026-12-20T23:30:00Z"))] }];
		assert.equal(studySummary(chats, { now: NOW, timeZone: "UTC" }).counts.week.lessonsStarted, 0);
		const berlin = studySummary(chats, { now: NOW, timeZone: "Europe/Berlin" });
		assert.equal(berlin.counts.week.lessonsStarted, 1);
		assert.equal(berlin.studiedToday, true);
	});

	it("uses UTC and says so for a time zone that is not valid", () => {
		const s = studySummary([], { now: NOW, timeZone: "Not/AZone" });
		assert.equal(s.timeZone, "UTC");
		assert.equal(s.timeZoneFallback, true);
	});

	it("does not count a message after now (a clock in the future)", () => {
		const s = studySummary([teach("t", "2026-12-23")], { now: NOW, timeZone: "UTC" });
		assert.equal(s.studyDays, 0);
		assert.equal(s.streak, 0);
		assert.deepEqual(s.counts.total, { lessonsStarted: 0, practiceSessions: 0, problemsSolved: 0 });
	});

	it("skips a chat that breaks the reader, and tells the caller", () => {
		const trap = { id: "r", role: "toolResult", toolCallId: "c", toolName: "quiz", isError: false, content: [], timestamp: NOW };
		Object.defineProperty(trap, "details", { get() { throw new Error("broken details"); } });
		const bad: StudyChat = { id: "bad", kind: "teach", messages: [trap as unknown as LhMessage] };
		const seen: string[] = [];
		const s = studySummary([bad, teach("t", "2026-12-21")], { now: NOW, timeZone: "UTC", onBrokenChat: (id) => seen.push(id) });
		assert.deepEqual(seen, ["bad"]);
		assert.equal(s.counts.total.lessonsStarted, 1);
		// With no callback, the chat is still skipped.
		assert.equal(studySummary([bad], { now: NOW, timeZone: "UTC" }).counts.total.lessonsStarted, 0);
	});

	it("keeps the good chats when one chat has broken messages", () => {
		const broken = { id: "b", kind: "teach", messages: "not a list" } as unknown as StudyChat;
		const s = studySummary([broken, teach("t", "2026-12-21")], { now: NOW, timeZone: "UTC" });
		assert.equal(s.streak, 1);
		assert.equal(s.counts.total.lessonsStarted, 1);
	});
});
