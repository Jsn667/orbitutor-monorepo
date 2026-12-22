/**
 * The due list of GET /api/practice/due (packages/core practice-due.ts):
 * which steps the server sends, their order, the steps that are due on the
 * learner's day, and the response parser that the clients use.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PlanTree } from "@orbitutor/core/contracts";
import { DAY_MS, replayLedger, type PracticeEvent } from "@orbitutor/core/practice-ledger";
import {
	DUE_WINDOW_MS,
	dueCountText,
	dueLessonIds,
	dueStepText,
	dueStepViews,
	dueToday,
	lessonOf, parsePracticeDueResponse,
	type DueLesson,
	type DueStepView,
} from "@orbitutor/core/practice-due";

const T0 = Date.UTC(2026, 11, 1, 9);
const iso = (ms: number) => new Date(ms).toISOString();
const tree = (ids: string[]): PlanTree => ({ nodes: ids.map((id) => ({ id, title: `Step ${id}` })), edges: [], version: 1 });
const lesson = (id: string, steps: string[]): DueLesson => ({ id, title: `Lesson ${id}`, kind: "teach", tree: tree(steps) });
const completed = (lessonChatId: string, stepId: string, at = T0): PracticeEvent => ({ type: "completed", lessonChatId, stepId, at: iso(at) });

describe("dueLessonIds", () => {
	it("gives each lesson with a step in the window one time, and no other lesson", () => {
		const now = T0 + DAY_MS;
		const states = replayLedger([
			completed("l1", "a"),
			completed("l1", "b"),
			completed("l2", "a", now + DUE_WINDOW_MS - DAY_MS),
			completed("l3", "a", now + DUE_WINDOW_MS - DAY_MS + 1),
		]);
		assert.deepEqual(dueLessonIds(states, now), ["l1", "l2"]);
	});

	it("gives nothing for an empty ledger", () => {
		assert.deepEqual(dueLessonIds(replayLedger([]), T0), []);
	});
});

describe("dueStepViews", () => {
	it("sorts the steps of all lessons by due time, most overdue first", () => {
		const now = T0 + 5 * DAY_MS;
		const states = replayLedger([completed("l1", "a", T0 + 2 * DAY_MS), completed("l2", "x", T0), completed("l1", "b", T0 + DAY_MS)]);
		const views = dueStepViews(states, [lesson("l1", ["a", "b"]), lesson("l2", ["x"])], now);
		assert.deepEqual(views.map((v) => `${v.lessonChatId}/${v.stepId}`), ["l2/x", "l1/b", "l1/a"]);
		assert.deepEqual(views[0], {
			lessonChatId: "l2",
			lessonTitle: "Lesson l2",
			stepId: "x",
			stepTitle: "Step x",
			level: "new",
			dueAt: iso(T0 + DAY_MS),
			sessions: 0,
		});
	});

	it("keeps the plan order for steps that are due at the same time", () => {
		const states = replayLedger([completed("l1", "c"), completed("l1", "a"), completed("l1", "b")]);
		const views = dueStepViews(states, [lesson("l1", ["a", "b", "c"])], T0 + DAY_MS);
		assert.deepEqual(views.map((v) => v.stepId), ["a", "b", "c"]);
	});

	it("gives the level and the session count from the reviews", () => {
		const states = replayLedger([
			completed("l1", "a"),
			{ type: "review", lessonChatId: "l1", stepId: "a", practiceChatId: "p", grade: "again", at: iso(T0 + DAY_MS) },
		]);
		const [view] = dueStepViews(states, [lesson("l1", ["a"])], T0 + 30 * DAY_MS);
		assert.equal(view?.level, "weak");
		assert.equal(view?.sessions, 1);
	});

	it("includes the end of the window and leaves out later steps", () => {
		const now = T0;
		const edge = now + DUE_WINDOW_MS - DAY_MS;
		const states = replayLedger([completed("l1", "a", edge), completed("l1", "b", edge + 1)]);
		assert.deepEqual(dueStepViews(states, [lesson("l1", ["a", "b"])], now).map((v) => v.stepId), ["a"]);
	});

	it("leaves out a step that is not in the plan (error state: the plan changed)", () => {
		const states = replayLedger([completed("l1", "gone"), completed("l1", "a")]);
		assert.deepEqual(dueStepViews(states, [lesson("l1", ["a"])], T0 + DAY_MS).map((v) => v.stepId), ["a"]);
	});

	it("leaves out a deleted lesson, a practice session and a lesson with no plan", () => {
		const states = replayLedger([completed("deleted", "a"), completed("p", "a"), completed("n", "a"), completed("u", "a")]);
		const lessons: DueLesson[] = [
			{ ...lesson("p", ["a"]), kind: "practice" },
			{ ...lesson("n", ["a"]), tree: null },
			{ id: "u", title: "U" },
		];
		assert.deepEqual(dueStepViews(states, lessons, T0 + DAY_MS), []);
	});
});

const view = (over: Partial<DueStepView> = {}): DueStepView => ({
	lessonChatId: "l1",
	lessonTitle: "Lesson",
	stepId: "a",
	stepTitle: "Step",
	level: "new",
	dueAt: iso(T0),
	sessions: 0,
	...over,
});

describe("dueToday", () => {
	const noon = new Date(2026, 11, 10, 12).getTime();
	const at = (day: number, hour: number, minute = 0) => view({ dueAt: iso(new Date(2026, 11, day, hour, minute).getTime()) });

	it("keeps overdue steps and the whole local day of now, and drops tomorrow", () => {
		const steps = [at(3, 9), at(10, 0), at(10, 23, 59), at(11, 0)];
		assert.deepEqual(dueToday(steps, noon), steps.slice(0, 3));
	});

	it("keeps the whole local day in each time zone and on the days when the clock changes, inside the server's window", () => {
		const before = process.env.TZ;
		// [time zone, start of the local day, start of the next local day]
		const days: [string, string, string][] = [
			["Pacific/Kiritimati", "2026-12-09T10:00:00Z", "2026-12-10T10:00:00Z"],
			["Pacific/Pago_Pago", "2026-12-10T11:00:00Z", "2026-12-11T11:00:00Z"],
			["America/New_York", "2026-11-01T04:00:00Z", "2026-11-02T05:00:00Z"], // 25 hours
			["America/New_York", "2026-03-08T05:00:00Z", "2026-03-09T04:00:00Z"], // 23 hours
		];
		try {
			for (const [zone, from, to] of days) {
				process.env.TZ = zone;
				const start = Date.parse(from);
				const next = Date.parse(to);
				const last = view({ stepId: "last", dueAt: iso(next - 1) });
				const steps = [last, view({ stepId: "tomorrow", dueAt: to })];
				for (const now of [start, next - 1]) assert.deepEqual(dueToday(steps, now), [last], `${zone} ${from}`);
				// The first moment of the day needs the most from the server.
				const states = replayLedger([completed("l1", "a", next - 1 - DAY_MS)]);
				assert.deepEqual(dueLessonIds(states, start), ["l1"], zone);
			}
		} finally {
			if (before === undefined) delete process.env.TZ;
			else process.env.TZ = before;
		}
	});
});

describe("due texts", () => {
	it("joins the level and the due text", () => {
		const now = new Date(2026, 11, 10, 12).getTime();
		assert.equal(dueStepText(view({ level: "weak", dueAt: iso(now - 2 * DAY_MS) }), now), "Weak · Overdue by 2 days");
	});

	it("counts the steps", () => {
		assert.equal(dueCountText(0), "No steps are due today.");
		assert.equal(dueCountText(1), "1 step is due.");
		assert.equal(dueCountText(4), "4 steps are due.");
	});
});

describe("parsePracticeDueResponse", () => {
	it("accepts a good body and drops unknown fields", () => {
		assert.deepEqual(parsePracticeDueResponse({ steps: [{ ...view(), extra: 1 }], more: 2 }), { steps: [view()] });
		assert.deepEqual(parsePracticeDueResponse({ steps: [] }), { steps: [] });
	});

	it("refuses a body that is not valid (error state: a bad body)", () => {
		for (const body of [null, undefined, "x", [], {}, { steps: {} }]) assert.equal(parsePracticeDueResponse(body), null);
	});

	it("drops a bad step and keeps the good ones", () => {
		const bad: unknown[] = [
			null,
			{ ...view(), lessonChatId: "" },
			{ ...view(), lessonChatId: 1 },
			{ ...view(), lessonTitle: null },
			{ ...view(), stepId: "" },
			{ ...view(), stepTitle: 3 },
			{ ...view(), level: "great" },
			{ ...view(), dueAt: "x" },
			{ ...view(), sessions: -1 },
		];
		for (const step of bad) assert.deepEqual(parsePracticeDueResponse({ steps: [step, view()] }), { steps: [view()] }, JSON.stringify(step));
	});
});

describe("lessonOf", () => {
	it("keeps the id, the title, the kind and the plan, and nothing else", () => {
		const tree = { nodes: [{ id: "a", title: "A" }], edges: [], version: 1 };
		const record = { id: "p", title: "Drill", kind: "practice" as const, tree, messages: [], imageSnapshots: {} };
		assert.deepEqual(lessonOf(record), { id: "p", title: "Drill", kind: "practice", tree });
		assert.deepEqual(lessonOf({ id: "l", title: "Tides" }), { id: "l", title: "Tides" });
	});
});
