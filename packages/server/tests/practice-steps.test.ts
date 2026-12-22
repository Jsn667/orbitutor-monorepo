/**
 * The step views of GET /api/practice/steps (packages/core
 * practice-steps.ts): which steps show a ring, and the response parser that
 * the clients use.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PlanTree } from "@orbitutor/core/contracts";
import { DAY_MS, replayLedger, type PracticeEvent } from "@orbitutor/core/practice-ledger";
import { lessonStepViews, parsePracticeStepsResponse, ringText, sessionsText } from "@orbitutor/core/practice-steps";

const T0 = Date.UTC(2026, 11, 1, 9);
const iso = (ms: number) => new Date(ms).toISOString();
const tree = (ids: string[]): PlanTree => ({ nodes: ids.map((id) => ({ id, title: id })), edges: [], version: 1 });
const completed = (stepId: string, lessonChatId = "lesson-1"): PracticeEvent => ({ type: "completed", lessonChatId, stepId, at: iso(T0) });

describe("lessonStepViews", () => {
	it("shows each complete step of the current plan, in plan order", () => {
		const states = replayLedger([completed("b"), completed("a")]);
		const views = lessonStepViews("lesson-1", tree(["a", "b", "c"]), states, T0 + 60_000);
		assert.deepEqual(views, [
			{ stepId: "a", level: "new", completedAt: iso(T0), dueAt: iso(T0 + DAY_MS), sessions: 0 },
			{ stepId: "b", level: "new", completedAt: iso(T0), dueAt: iso(T0 + DAY_MS), sessions: 0 },
		]);
	});

	it("hides steps that are no longer in the plan, and other lessons' steps (error state: the plan changed)", () => {
		const states = replayLedger([completed("gone"), completed("a", "lesson-2"), completed("a")]);
		assert.deepEqual(
			lessonStepViews("lesson-1", tree(["a"]), states, T0).map((v) => v.stepId),
			["a"],
		);
		assert.deepEqual(lessonStepViews("lesson-1", null, states, T0), []);
	});

	it("shows nothing without a plan", () => {
		const states = replayLedger([completed("a")]);
		assert.deepEqual(lessonStepViews("lesson-1", null, states, T0), []);
		assert.deepEqual(lessonStepViews("lesson-1", undefined, states, T0), []);
	});

	it("gives a null completion time for a step with a review only", () => {
		const states = replayLedger([{ type: "review", lessonChatId: "lesson-1", stepId: "a", practiceChatId: "p", grade: "good", at: iso(T0) }]);
		assert.equal(lessonStepViews("lesson-1", tree(["a"]), states, T0)[0]?.completedAt, null);
	});

	it("gives the level and the session count after practice", () => {
		const states = replayLedger([
			completed("a"),
			{ type: "review", lessonChatId: "lesson-1", stepId: "a", practiceChatId: "p", grade: "good", at: iso(T0 + DAY_MS) },
		]);
		const [view] = lessonStepViews("lesson-1", tree(["a"]), states, T0 + DAY_MS);
		assert.equal(view!.level, "okay");
		assert.equal(view!.sessions, 1);
		assert.equal(view!.dueAt, iso(T0 + 4 * DAY_MS));
	});
});

describe("parsePracticeStepsResponse", () => {
	const good = {
		lessonChatId: "lesson-1",
		steps: [{ stepId: "a", level: "new", completedAt: iso(T0), dueAt: iso(T0 + DAY_MS), sessions: 0 }],
	};

	it("accepts a good body", () => {
		assert.deepEqual(parsePracticeStepsResponse(good), good);
		assert.deepEqual(parsePracticeStepsResponse({ ...good, steps: [{ ...good.steps[0], completedAt: null }] })?.steps[0]?.completedAt, null);
	});

	it("accepts each level", () => {
		for (const level of ["new", "weak", "okay", "strong"]) {
			const body = { ...good, steps: [{ ...good.steps[0], level }] };
			assert.deepEqual(parsePracticeStepsResponse(body), body);
		}
	});

	it("refuses a body that is not valid (error state: a bad body)", () => {
		assert.equal(parsePracticeStepsResponse(null), null);
		assert.equal(parsePracticeStepsResponse({ steps: [] }), null);
		assert.equal(parsePracticeStepsResponse({ lessonChatId: "l" }), null);
		assert.equal(parsePracticeStepsResponse({ lessonChatId: "l", steps: {} }), null);
	});

	it("drops a bad step and keeps the good ones", () => {
		const step = good.steps[0]!;
		const bad = [
			{ ...step, level: "great" },
			{ ...step, stepId: "" },
			{ ...step, dueAt: "x" },
			{ ...step, completedAt: "x" },
			{ ...step, sessions: -1 },
			{ ...step, sessions: 1.5 },
			{ ...step, stepId: 3 },
			{ ...step, dueAt: 2026 },
			"x",
			null,
		];
		const parsed = parsePracticeStepsResponse({ lessonChatId: "lesson-1", steps: [...bad, step] });
		assert.deepEqual(parsed?.steps, [step]);
	});
});

describe("ringText", () => {
	it("says the level and the due text", () => {
		const now = new Date(2026, 11, 1, 10).getTime();
		const tomorrow = new Date(2026, 11, 2, 9).getTime();
		assert.equal(ringText({ stepId: "a", level: "new", completedAt: null, dueAt: iso(tomorrow), sessions: 0 }, now), "New · Due tomorrow");
		assert.equal(ringText({ stepId: "a", level: "weak", completedAt: null, dueAt: iso(now - 3 * DAY_MS), sessions: 2 }, now), "Weak · Overdue by 3 days");
	});
});

describe("sessionsText", () => {
	it("counts the practice sessions", () => {
		assert.deepEqual([0, 1, 2].map(sessionsText), ["No practice sessions yet", "1 practice session", "2 practice sessions"]);
	});
});
