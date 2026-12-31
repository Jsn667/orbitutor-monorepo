/**
 * The review ledger in packages/core (practice-ledger.ts): the line parser,
 * the grade map, the replay, the 4 strength levels, the due text and the
 * step completions from a lesson transcript (docs/practice/PLAN.md 4.2 to
 * 4.5, ADR 0003).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LhMessage } from "@orbitutor/core/native-messages";
import type { PlanTree } from "@orbitutor/core/contracts";
import {
	DAY_MS,
	FIRST_PRACTICE_DAYS,
	STRENGTH_THRESHOLDS,
	daysUntilDue,
	dueText,
	gradeForOutcome,
	localDayNumber,
	parseLedgerLines,
	parseLedgerText,
	parsePracticeEvent,
	replayLedger,
	serializePracticeEvent,
	stepCompletions,
	stepKey,
	strengthLevel,
	strengthLabel,
	type PracticeEvent,
	ownCompletions,
} from "@orbitutor/core/practice-ledger";
import { retrievability } from "@orbitutor/core/practice-fsrs";

const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();
const completed = (stepId: string, at: number, lessonChatId = "lesson-1"): PracticeEvent => ({ type: "completed", lessonChatId, stepId, at: iso(at) });
const review = (stepId: string, grade: "again" | "hard" | "good", at: number, practiceChatId = "p1", lessonChatId = "lesson-1"): PracticeEvent => ({
	type: "review",
	lessonChatId,
	stepId,
	practiceChatId,
	grade,
	at: iso(at),
});

describe("gradeForOutcome (PLAN.md 4.4)", () => {
	it("maps each conclude outcome", () => {
		assert.equal(gradeForOutcome("solved"), "good");
		assert.equal(gradeForOutcome("solvedWithHints"), "hard");
		assert.equal(gradeForOutcome("movedOn"), "again");
		assert.equal(gradeForOutcome("surrendered"), "again");
		assert.equal(gradeForOutcome("dismissed"), null);
		assert.equal(gradeForOutcome("something-else"), null);
	});
});

describe("parsePracticeEvent", () => {
	it("accepts the three event types and round-trips them", () => {
		const events: PracticeEvent[] = [completed("a", T0), review("a", "hard", T0 + DAY_MS), { type: "backfill", version: 1, at: iso(T0) }];
		for (const event of events) assert.deepEqual(parsePracticeEvent(JSON.parse(serializePracticeEvent(event))), event);
	});

	it("refuses broken shapes", () => {
		const bad: unknown[] = [
			null,
			"text",
			[],
			{},
			{ type: "completed", lessonChatId: "l", stepId: "s" },
			{ type: "completed", lessonChatId: "", stepId: "s", at: iso(T0) },
			{ type: "completed", lessonChatId: "l", stepId: "", at: iso(T0) },
			{ type: "completed", lessonChatId: "l", stepId: 3, at: iso(T0) },
			{ type: "completed", lessonChatId: "l", stepId: "s", at: "not a date" },
			{ type: "review", lessonChatId: "l", stepId: "s", practiceChatId: "p", grade: "easy", at: iso(T0) },
			{ type: "review", lessonChatId: "l", stepId: "s", practiceChatId: "", grade: "good", at: iso(T0) },
			{ type: "review", lessonChatId: "l", stepId: "s", grade: "good", at: iso(T0) },
			{ type: "backfill", version: 2, at: iso(T0) },
			{ type: "backfill", version: 1 },
			{ type: "other", at: iso(T0) },
			{ type: "other", lessonChatId: "l", stepId: "s", practiceChatId: "p", grade: "good", at: iso(T0) },
			{ type: "completed", lessonChatId: "l", stepId: "s", at: 2026 },
		];
		for (const value of bad) assert.equal(parsePracticeEvent(value), null, JSON.stringify(value));
	});

	it("accepts each grade", () => {
		for (const grade of ["again", "hard", "good"] as const) {
			const event = review("a", grade, T0);
			assert.deepEqual(parsePracticeEvent(JSON.parse(serializePracticeEvent(event))), event);
		}
	});

	it("keeps only the known fields", () => {
		const parsed = parsePracticeEvent({ ...completed("a", T0), extra: "x" });
		assert.deepEqual(parsed, completed("a", T0));
	});
});

describe("parseLedgerText (error state: broken lines)", () => {
	it("reads an empty text as no events", () => {
		assert.deepEqual(parseLedgerText(""), { events: [], brokenLines: 0 });
		assert.deepEqual(parseLedgerText("\n\n"), { events: [], brokenLines: 0 });
	});

	it("skips broken lines and counts them", () => {
		const text = [serializePracticeEvent(completed("a", T0)), "{not json", JSON.stringify({ type: "completed" }), "", serializePracticeEvent(completed("b", T0))].join("\n");
		const { events, brokenLines } = parseLedgerText(text);
		assert.deepEqual(events, [completed("a", T0), completed("b", T0)]);
		assert.equal(brokenLines, 2);
	});

	it("counts a line that holds two events as one broken line", () => {
		const two = `${serializePracticeEvent(completed("a", T0))},${serializePracticeEvent(completed("b", T0))}`;
		const text = [serializePracticeEvent(completed("c", T0)), two].join("\n");
		assert.deepEqual(parseLedgerText(text), { events: [completed("c", T0)], brokenLines: 1 });
	});

	it("counts a valid JSON line that is not an event as broken", () => {
		const text = [serializePracticeEvent(completed("c", T0)), "42", "null", "[]"].join("\n");
		assert.deepEqual(parseLedgerText(text), { events: [completed("c", T0)], brokenLines: 3 });
	});

	it("reads one event from each string of parseLedgerLines, also when it spans lines (database rows)", () => {
		const pretty = JSON.stringify(completed("a", T0), null, 2);
		assert.ok(pretty.includes("\n"));
		assert.deepEqual(parseLedgerLines([pretty, "{broken", serializePracticeEvent(completed("b", T0))]), {
			events: [completed("a", T0), completed("b", T0)],
			brokenLines: 1,
		});
	});

	it("skips lines with only white space and does not count them", () => {
		const text = `${serializePracticeEvent(completed("a", T0))}\n  \n\t\n`;
		assert.deepEqual(parseLedgerText(text), { events: [completed("a", T0)], brokenLines: 0 });
	});

	it("reads a last line with no line end (a cut write)", () => {
		const text = `${serializePracticeEvent(completed("a", T0))}\n{"type":"compl`;
		assert.deepEqual(parseLedgerText(text), { events: [completed("a", T0)], brokenLines: 1 });
	});
});

describe("replayLedger", () => {
	it("makes a new step due FIRST_PRACTICE_DAYS after completion", () => {
		assert.equal(FIRST_PRACTICE_DAYS, 1);
		const state = replayLedger([completed("a", T0)]).get(stepKey("lesson-1", "a"))!;
		assert.equal(state.completedAt, T0);
		assert.equal(state.sessions, 0);
		assert.equal(state.memory, null);
		assert.equal(state.dueAt, T0 + DAY_MS);
	});

	it("keeps the first completion only", () => {
		const state = replayLedger([completed("a", T0), completed("a", T0 + 5 * DAY_MS)]).get(stepKey("lesson-1", "a"))!;
		assert.equal(state.completedAt, T0);
		assert.equal(state.dueAt, T0 + DAY_MS);
	});

	it("uses the earliest completion when a later line has an earlier time (backfill)", () => {
		const state = replayLedger([completed("a", T0 + 3 * DAY_MS), completed("a", T0)]).get(stepKey("lesson-1", "a"))!;
		assert.equal(state.completedAt, T0);
	});

	it("keys by lesson and step", () => {
		const states = replayLedger([completed("a", T0), completed("a", T0, "lesson-2"), completed("b", T0)]);
		assert.equal(states.size, 3);
		assert.ok(states.has(stepKey("lesson-2", "a")));
		assert.notEqual(stepKey("ab", "c"), stepKey("a", "bc"));
	});

	it("schedules reviews with FSRS (Good, Good)", () => {
		const r1 = T0 + DAY_MS;
		const r2 = r1 + 2 * DAY_MS;
		const state = replayLedger([completed("a", T0), review("a", "good", r1), review("a", "good", r2, "p2")]).get(stepKey("lesson-1", "a"))!;
		assert.equal(state.sessions, 2);
		assert.equal(state.lastReviewAt, r2);
		// Good on a new card: S 2.3065, 3 days. Good after 2 days: S about 11.
		assert.ok(state.memory!.stability > 10 && state.memory!.stability < 13, String(state.memory!.stability));
		assert.equal(state.dueAt, r2 + Math.round(state.memory!.stability) * DAY_MS);
	});

	it("counts elapsed whole days between reviews", () => {
		const r1 = T0 + DAY_MS;
		// 2.9 days later is 2 whole days: the same state as exactly 2 days.
		const a = replayLedger([completed("a", T0), review("a", "good", r1), review("a", "good", r1 + 2.9 * DAY_MS, "p2")]).get(stepKey("lesson-1", "a"))!;
		const b = replayLedger([completed("a", T0), review("a", "good", r1), review("a", "good", r1 + 2 * DAY_MS, "p2")]).get(stepKey("lesson-1", "a"))!;
		assert.equal(a.memory!.stability, b.memory!.stability);
		const c = replayLedger([completed("a", T0), review("a", "good", r1), review("a", "good", r1 + 3 * DAY_MS, "p2")]).get(stepKey("lesson-1", "a"))!;
		assert.ok(c.memory!.stability > b.memory!.stability);
	});

	it("counts one review for each step in each session: the lowest grade at the time of the first line (slice L2)", () => {
		const r1 = T0 + DAY_MS;
		const lowered = replayLedger([completed("a", T0), review("a", "good", r1), review("a", "again", r1 + 3_600_000)]).get(stepKey("lesson-1", "a"))!;
		const single = replayLedger([completed("a", T0), review("a", "again", r1)]).get(stepKey("lesson-1", "a"))!;
		assert.deepEqual(lowered, single);
		assert.equal(lowered.sessions, 1);
		assert.equal(lowered.lastReviewAt, r1);
	});

	it("lowers an old session's grade at its own time, also after a newer session", () => {
		const r1 = T0 + DAY_MS;
		const r2 = r1 + 3 * DAY_MS;
		const late = replayLedger([completed("a", T0), review("a", "good", r1, "p1"), review("a", "good", r2, "p2"), review("a", "again", r2 + DAY_MS, "p1")]).get(stepKey("lesson-1", "a"))!;
		const direct = replayLedger([completed("a", T0), review("a", "again", r1, "p1"), review("a", "good", r2, "p2")]).get(stepKey("lesson-1", "a"))!;
		assert.deepEqual(late, direct);
		assert.equal(late.sessions, 2);
	});

	it("never raises the grade of a session with a later line", () => {
		const r1 = T0 + DAY_MS;
		const raised = replayLedger([completed("a", T0), review("a", "hard", r1), review("a", "good", r1 + 1)]).get(stepKey("lesson-1", "a"))!;
		const single = replayLedger([completed("a", T0), review("a", "hard", r1)]).get(stepKey("lesson-1", "a"))!;
		assert.deepEqual(raised, single);
	});

	it("keeps the reviews of two sessions, and of two steps in one session, apart", () => {
		const r1 = T0 + DAY_MS;
		const r2 = r1 + 3 * DAY_MS;
		const states = replayLedger([completed("a", T0), completed("b", T0), review("a", "good", r1, "p1"), review("b", "again", r1, "p1"), review("a", "good", r2, "p2")]);
		assert.equal(states.get(stepKey("lesson-1", "a"))!.sessions, 2);
		assert.equal(states.get(stepKey("lesson-1", "b"))!.sessions, 1);
	});

	it("sorts events by time before the replay", () => {
		const r1 = T0 + DAY_MS;
		const r2 = r1 + 3 * DAY_MS;
		const inOrder = replayLedger([completed("a", T0), review("a", "again", r1), review("a", "good", r2, "p2")]).get(stepKey("lesson-1", "a"))!;
		const shuffled = replayLedger([review("a", "good", r2, "p2"), completed("a", T0), review("a", "again", r1)]).get(stepKey("lesson-1", "a"))!;
		assert.deepEqual(shuffled, inOrder);
	});

	it("keeps the line order for events with the same time", () => {
		const state = (events: PracticeEvent[]) => replayLedger(events).get(stepKey("lesson-1", "a"))!.memory;
		const againThenGood = state([review("a", "again", T0), review("a", "good", T0, "p2")]);
		const goodThenAgain = state([review("a", "good", T0), review("a", "again", T0, "p2")]);
		assert.notDeepEqual(againThenGood, goodThenAgain);
		assert.deepEqual(state([review("a", "again", T0), review("a", "good", T0, "p2"), completed("a", T0)]), againThenGood);
	});

	it("keeps the review due date when a completion comes after a review (backfill)", () => {
		const later = T0 + 6 * 60 * 60 * 1000;
		const state = replayLedger([review("a", "good", T0), completed("a", later)]).get(stepKey("lesson-1", "a"))!;
		assert.equal(state.completedAt, later);
		assert.equal(state.dueAt, T0 + 3 * DAY_MS);
	});

	it("starts a step from a review when no completion exists", () => {
		const state = replayLedger([review("a", "good", T0)]).get(stepKey("lesson-1", "a"))!;
		assert.equal(state.completedAt, null);
		assert.equal(state.sessions, 1);
		assert.equal(state.dueAt, T0 + 3 * DAY_MS);
	});

	it("ignores the backfill marker", () => {
		assert.equal(replayLedger([{ type: "backfill", version: 1, at: iso(T0) }]).size, 0);
	});
});

describe("strengthLevel (PLAN.md 4.5)", () => {
	const base = replayLedger([completed("a", T0)]).get(stepKey("lesson-1", "a"))!;

	it("names the thresholds", () => {
		assert.deepEqual(STRENGTH_THRESHOLDS, { okayRecall: 0.8, strongRecall: 0.9, strongStabilityDays: 14 });
	});

	it("is New with no practice, also long after the due date", () => {
		assert.equal(strengthLevel(base, T0), "new");
		assert.equal(strengthLevel(base, T0 + 100 * DAY_MS), "new");
	});

	it("is New when the memory or the last review time is missing", () => {
		assert.equal(strengthLevel({ ...base, memory: null, lastReviewAt: T0 }, T0), "new");
		assert.equal(strengthLevel({ ...base, memory: { stability: 30, difficulty: 5 }, lastReviewAt: null }, T0), "new");
	});

	it("is Okay right after a first Good, Weak much later", () => {
		const s = replayLedger([completed("a", T0), review("a", "good", T0 + DAY_MS)]).get(stepKey("lesson-1", "a"))!;
		// S 2.3065: R stays at or over 0.9 for 2.3 days, but S < 14: Okay.
		assert.equal(strengthLevel(s, T0 + DAY_MS), "okay");
		assert.equal(strengthLevel(s, T0 + DAY_MS + 30 * DAY_MS), "weak");
	});

	it("uses the exact boundaries", () => {
		const at = (stability: number, days: number) => strengthLevel({ ...base, sessions: 1, memory: { stability, difficulty: 5 }, lastReviewAt: T0 }, T0 + days * DAY_MS);
		// R(t = S) = 0.9 exactly.
		assert.equal(at(14, 14), "strong");
		assert.equal(at(13.99, 0), "okay");
		assert.equal(at(14, 14.01), "okay");
		// R = 0.8 boundary: the last whole millisecond with R(t, 20) >= 0.8.
		// R is rounded to 8 decimals, so R is exactly 0.8 there: still Okay.
		let lo = 0;
		let hi = 200 * DAY_MS;
		while (hi - lo > 1) {
			const mid = Math.floor((lo + hi) / 2);
			if (retrievability(mid / DAY_MS, 20) >= 0.8) lo = mid;
			else hi = mid;
		}
		assert.equal(retrievability(lo / DAY_MS, 20), 0.8);
		assert.equal(at(20, lo / DAY_MS), "okay");
		assert.equal(at(20, hi / DAY_MS), "weak");
	});

	it("labels each level", () => {
		assert.equal(strengthLabel("new"), "New");
		assert.equal(strengthLabel("weak"), "Weak");
		assert.equal(strengthLabel("okay"), "Okay");
		assert.equal(strengthLabel("strong"), "Strong");
	});
});

describe("due text", () => {
	it("says today, tomorrow, in N days, or overdue", () => {
		assert.equal(dueText(0), "Due today");
		assert.equal(dueText(1), "Due tomorrow");
		assert.equal(dueText(2), "Due in 2 days");
		assert.equal(dueText(30), "Due in 30 days");
		assert.equal(dueText(-1), "Overdue by 1 day");
		assert.equal(dueText(-2), "Overdue by 2 days");
	});

	it("counts calendar days in local time, not 24-hour blocks", () => {
		const evening = new Date(2026, 11, 1, 23, 30).getTime();
		const nextMorning = new Date(2026, 11, 2, 0, 30).getTime();
		assert.equal(localDayNumber(nextMorning) - localDayNumber(evening), 1);
		assert.equal(daysUntilDue(nextMorning, evening), 1);
		assert.equal(daysUntilDue(evening, nextMorning), -1);
		assert.equal(daysUntilDue(evening + 60_000, evening), 0);
		const later = new Date(2026, 11, 11, 8, 0).getTime();
		assert.equal(daysUntilDue(later, evening), 10);
	});
});

// ─── step completions from a transcript ──────────────────────────────────────

const plan = (ids: string[]): PlanTree => ({ nodes: ids.map((id) => ({ id, title: id.toUpperCase() })), edges: [], version: 1 });
let seq = 0;
const quizAt = (nodeId: string | undefined, timestamp: number, name = "quiz"): LhMessage =>
	({
		id: `m${(seq += 1)}`,
		role: "assistant",
		timestamp,
		content: [{ type: "toolCall", id: `c${seq}`, name, arguments: nodeId === undefined ? {} : { nodeId } }],
	}) as unknown as LhMessage;
const userAt = (timestamp: number): LhMessage => ({ id: `u${(seq += 1)}`, role: "user", timestamp, content: "hi" }) as unknown as LhMessage;

describe("stepCompletions (PLAN.md 4.2)", () => {
	it("completes a step when the lesson moves past it, at the time of the later step's first call", () => {
		const messages = [quizAt("a", T0), quizAt("a", T0 + 10), userAt(T0 + 20), quizAt("b", T0 + 30), quizAt("c", T0 + 40)];
		assert.deepEqual(stepCompletions(plan(["a", "b", "c"]), messages), [
			{ stepId: "a", at: T0 + 30 },
			{ stepId: "b", at: T0 + 40 },
		]);
	});

	it("does not complete the current step", () => {
		assert.deepEqual(stepCompletions(plan(["a"]), [quizAt("a", T0)]), []);
		assert.deepEqual(stepCompletions(plan(["a"]), []), []);
	});

	it("keeps the first completion after a revisit", () => {
		const messages = [quizAt("a", T0), quizAt("b", T0 + 1), quizAt("a", T0 + 2), quizAt("b", T0 + 3)];
		assert.deepEqual(stepCompletions(plan(["a", "b"]), messages), [
			{ stepId: "a", at: T0 + 1 },
			{ stepId: "b", at: T0 + 2 },
		]);
	});

	it("ignores untagged calls, other tools and steps not in the plan (error state: the plan changed)", () => {
		const messages = [quizAt("a", T0), quizAt(undefined, T0 + 1), quizAt("gone", T0 + 2), quizAt("b", T0 + 3, "search"), quizAt("b", T0 + 4, "explain")];
		assert.deepEqual(stepCompletions(plan(["a", "b"]), messages), [{ stepId: "a", at: T0 + 4 }]);
	});

	it("gives null when the message has no time", () => {
		const noTime = { ...quizAt("b", 0), timestamp: undefined } as unknown as LhMessage;
		assert.deepEqual(stepCompletions(plan(["a", "b"]), [quizAt("a", T0), noTime]), [{ stepId: "a", at: null }]);
	});

	it("gives null when the message time is not a finite number", () => {
		for (const timestamp of [String(T0), Number.NaN, Number.POSITIVE_INFINITY, 8.64e15 + 1, -8.64e15 - 1]) {
			const badTime = { ...quizAt("b", 0), timestamp } as unknown as LhMessage;
			assert.deepEqual(stepCompletions(plan(["a", "b"]), [quizAt("a", T0), badTime]), [{ stepId: "a", at: null }]);
		}
	});

	it("keeps the largest and the smallest time that a Date can hold", () => {
		for (const timestamp of [8.64e15, -8.64e15]) {
			const edgeTime = { ...quizAt("b", 0), timestamp } as unknown as LhMessage;
			assert.deepEqual(stepCompletions(plan(["a", "b"]), [quizAt("a", T0), edgeTime]), [{ stepId: "a", at: timestamp }]);
		}
	});
});

describe("ownCompletions", () => {
	const received = (message: LhMessage) => ({ ...message, received: true }) as LhMessage;
	const noTime = (nodeId: string) => ({ ...quizAt(nodeId, 0), timestamp: undefined }) as unknown as LhMessage;
	const all = plan(["a", "b", "c", "d"]);
	const NOW = T0 + 1_000_000;
	it("gives the same steps for a lesson that only this computer has", () => {
		for (const messages of [
			[],
			[quizAt("a", T0)],
			[quizAt("a", T0), quizAt("a", T0 + 1), quizAt("b", T0 + 2), quizAt("a", T0 + 3), quizAt("b", T0 + 4), quizAt("c", T0 + 4)],
			[quizAt("a", T0), noTime("b"), quizAt("c", T0 + 1), noTime("d")],
		]) assert.deepEqual(ownCompletions(all, messages, NOW), stepCompletions(all, messages));
	});
	it("a step needs a later own step with a later time", () => {
		assert.deepEqual(ownCompletions(all, [quizAt("c", T0 + 2), quizAt("b", T0 + 1), quizAt("a", T0)], NOW), []);
		assert.deepEqual(ownCompletions(all, [quizAt("c", T0 + 2), quizAt("a", T0), quizAt("b", T0 + 1), quizAt("d", T0 + 3)], NOW), [
			{ stepId: "a", at: T0 + 1 }, { stepId: "b", at: T0 + 3 }, { stepId: "c", at: T0 + 3 },
		]);
		assert.deepEqual(ownCompletions(all, [quizAt("a", T0 + 5), quizAt("b", T0 + 1), quizAt("a", T0 + 6)], NOW), [{ stepId: "b", at: T0 + 6 }]);
	});
	it("a step of another device counts neither as the step nor as the later one", () => {
		assert.deepEqual(ownCompletions(all, [quizAt("a", T0), received(quizAt("b", T0 + 1)), quizAt("c", T0 + 2), received(quizAt("d", T0 + 3))], NOW), [{ stepId: "a", at: T0 + 2 }]);
	});
	it("a time in the future does not stop the steps after it", () => {
		const stepsAt = (...times: [string, number][]) => ownCompletions(all, times.map(([id, at]) => quizAt(id, at)), NOW);
		const [early, late] = [NOW + 1, NOW + 500];
		assert.deepEqual(stepsAt(["a", late], ["b", T0], ["c", T0 + 1]), [{ stepId: "a", at: T0 }, { stepId: "b", at: T0 + 1 }]);
		assert.deepEqual(stepsAt(["a", late], ["b", early], ["c", NOW]), [{ stepId: "b", at: NOW }, { stepId: "a", at: NOW }]);
		assert.deepEqual(stepsAt(["a", late], ["b", early]), [], "two wrong times keep their order");
		assert.deepEqual(stepsAt(["a", NOW], ["b", T0]), [], "the time of now is not in the future");
	});
	it("needs a short time for 20,000 steps in the worst order", () => {
		const steps = Array.from({ length: 20_000 }, (_, i) => quizAt(i % 2 ? "a" : "b", T0 - i));
		const start = performance.now();
		assert.deepEqual(ownCompletions(all, steps, NOW), []);
		assert.ok(performance.now() - start < 2000);
	});
});
