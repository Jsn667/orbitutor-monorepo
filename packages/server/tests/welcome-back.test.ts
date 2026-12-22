import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { projectView } from "@orbitutor/core/view";
import {
	daysSince,
	lastChatTarget,
	lastMessageAt,
	nextStep,
	warmUpSteps,
	welcomeBack,
} from "@orbitutor/core/welcome-back";
import type { PlanTree } from "@orbitutor/core/contracts/plan";
import type { LhMessage } from "@orbitutor/core/native-messages";

// Slice L5 (docs/practice/PLAN.md 4.8): when the welcome back card shows,
// and what it holds.

const at = (iso: string) => Date.parse(iso);
const tutor = (id: string, time: number | undefined, text: string, step?: string): LhMessage =>
	({
		id, role: "assistant", timestamp: time, stopReason: "stop",
		content: [
			...(text ? [{ type: "text", text }] : []),
			...(step ? [{ type: "toolCall", id: `c-${id}`, name: "quiz", arguments: { nodeId: step } }] : []),
		],
	}) as unknown as LhMessage;
const learner = (id: string, time: number | undefined): LhMessage =>
	({ id, role: "user", content: "my answer", timestamp: time }) as unknown as LhMessage;
const marker = (id: string, time: number): LhMessage =>
	({ id, role: "custom", customType: "x", content: "x", display: true, timestamp: time }) as unknown as LhMessage;

const plan = (ids: string[], edges: [string, string][] = []): PlanTree => ({
	nodes: ids.map((id) => ({ id, title: `Title ${id}`, summary: `Summary ${id}` })),
	edges: edges.map(([from, to]) => ({ from, to })),
	version: 1,
});
const CHAIN = plan(["a", "b", "c", "d", "e"], [["a", "b"], ["b", "c"], ["c", "d"], ["d", "e"]]);

const LAST = at("2026-12-10T12:00:00Z");
const LESSON = [
	tutor("m1", LAST - 5000, "About a", "a"),
	tutor("m2", LAST - 4000, "About b", "b"),
	learner("m3", LAST),
];
const card = (over: Partial<Parameters<typeof welcomeBack>[0]> = {}) =>
	welcomeBack({ tree: CHAIN, messages: LESSON, now: at("2026-12-13T12:00:00Z"), timeZone: "UTC", closedAt: null, ...over });

describe("lastMessageAt", () => {
	it("is the last learner or tutor message; markers and tool results do not count", () => {
		assert.equal(lastMessageAt([tutor("m1", 10, "x"), learner("m2", 20), marker("m3", 30)]), 20);
		assert.equal(lastMessageAt([learner("m1", 10), tutor("m2", 20, "x")]), 20);
	});
	it("skips a message with no usable time", () => {
		assert.equal(lastMessageAt([learner("m1", 10), learner("m2", undefined), learner("m3", Number.NaN)]), 10);
	});
	it("skips a time that is text, and takes the largest time that a date can hold", () => {
		assert.equal(lastMessageAt([learner("m1", 10), learner("m2", "20" as unknown as number)]), 10);
		assert.equal(lastMessageAt([learner("m1", 10), learner("m2", 8.64e15)]), 8.64e15);
	});
	it("uses the order, not the largest time (one message came from a fast clock)", () => {
		assert.equal(lastMessageAt([learner("m1", 9_000), tutor("m2", 20, "x")]), 20);
	});
	it("is null with no message", () => assert.equal(lastMessageAt([]), null));
});

describe("daysSince", () => {
	it("counts local calendar days, not blocks of 24 hours", () => {
		assert.equal(daysSince(at("2026-12-10T23:50:00Z"), at("2026-12-12T00:10:00Z"), "UTC"), 2);
		assert.equal(daysSince(at("2026-12-10T00:10:00Z"), at("2026-12-11T23:50:00Z"), "UTC"), 1);
	});
	it("uses the learner's time zone", () => {
		const last = at("2026-12-10T02:00:00Z");
		const now = at("2026-12-11T12:00:00Z");
		assert.equal(daysSince(last, now, "UTC"), 1);
		assert.equal(daysSince(last, now, "America/New_York"), 2);
	});
	it("counts correctly over both changes of summer time", () => {
		assert.equal(daysSince(at("2026-03-07T05:30:00Z"), at("2026-03-09T04:30:00Z"), "America/New_York"), 2);
		assert.equal(daysSince(at("2026-10-31T04:30:00Z"), at("2026-11-02T04:30:00Z"), "America/New_York"), 1);
	});
	it("reads an unknown time zone as UTC", () => {
		assert.equal(daysSince(at("2026-12-10T02:00:00Z"), at("2026-12-11T12:00:00Z"), "Not/AZone"), 1);
	});
});

describe("nextStep", () => {
	it("is the ready step after the current one, before other ready steps", () => {
		const tree = plan(["x", "a", "b"], [["a", "b"]]);
		assert.equal(nextStep(tree, new Set(["a"]), "a")?.id, "b");
	});
	it("does not take a ready step that follows a different step", () => {
		const tree = plan(["a", "b", "x", "y"], [["a", "x"], ["b", "y"]]);
		assert.equal(nextStep(tree, new Set(["a", "b"]), "b")?.id, "y");
	});
	it("does not take a following step with a prerequisite that is not reached", () => {
		const tree = plan(["a", "join", "other"], [["a", "join"], ["other", "join"]]);
		assert.equal(nextStep(tree, new Set(["a"]), "a")?.id, "other");
	});
	it("takes any open step when none is ready (a plan with a cycle)", () => {
		const tree = plan(["a", "b", "c"], [["b", "c"], ["c", "b"]]);
		assert.equal(nextStep(tree, new Set(["a"]), "a")?.id, "b");
	});
	it("is the first step before the lesson starts, and null after the last step", () => {
		assert.equal(nextStep(CHAIN, new Set(), null)?.id, "a");
		assert.equal(nextStep(CHAIN, new Set(["a", "b", "c", "d", "e"]), "e"), null);
	});
});

describe("warmUpSteps", () => {
	it("is the last 3 different steps in lesson order", () => {
		assert.deepEqual(warmUpSteps(["a", "b", "c", "d"]), ["b", "c", "d"]);
		assert.deepEqual(warmUpSteps(["a", "b", "c", "a"]), ["b", "c", "a"]);
		assert.deepEqual(warmUpSteps(["a", "b", "a", "b"]), ["a", "b"]);
	});
	it("takes fewer steps when the lesson has fewer", () => {
		assert.deepEqual(warmUpSteps(["a"]), ["a"]);
		assert.deepEqual(warmUpSteps([]), []);
	});
});

describe("welcomeBack", () => {
	it("holds the current step, the next step, the last message and the warm-up", () => {
		assert.deepEqual(card(), {
			lastAt: LAST,
			days: 3,
			current: CHAIN.nodes[1],
			next: CHAIN.nodes[2],
			warmUpStepIds: ["a", "b"],
		});
	});
	it("shows from 2 days, not from 1", () => {
		assert.equal(card({ now: at("2026-12-11T23:59:00Z") }), null);
		assert.equal(card({ now: at("2026-12-12T00:01:00Z") })?.days, 2);
	});
	it("does not show when the last message is in the future (a wrong clock)", () => {
		assert.equal(card({ now: at("2026-12-01T12:00:00Z") }), null);
	});
	it("skips a time that no date can hold, and does not throw (error state)", () => {
		for (const broken of [1e16, -1e16]) {
			assert.equal(card({ messages: [learner("m1", broken)] }), null);
			assert.equal(card({ messages: [...LESSON, learner("m9", broken)] })?.lastAt, LAST);
		}
		assert.equal(card({ messages: [learner("m1", 8.64e15)] }), null);
		assert.equal(card({ messages: [learner("m1", 8.64e15)], timeZone: "Pacific/Kiritimati" }), null);
	});
	it("does not show in an empty lesson", () => assert.equal(card({ messages: [] }), null));
	it("stays closed until a newer message and a new gap", () => {
		assert.equal(card({ closedAt: LAST }), null);
		assert.equal(card({ closedAt: LAST, now: at("2027-01-20T12:00:00Z") }), null);
		const later = [...LESSON, tutor("m4", at("2026-12-13T13:00:00Z"), "Again", "b")];
		assert.equal(card({ closedAt: LAST, messages: later, now: at("2026-12-14T12:00:00Z") }), null);
		assert.equal(card({ closedAt: LAST, messages: later, now: at("2026-12-15T12:00:00Z") })?.days, 2);
	});
	it("holds only the last message in a lesson with no plan", () => {
		for (const tree of [null, undefined]) {
			const shown = card({ tree });
			assert.deepEqual([shown?.lastAt, shown?.current, shown?.next, shown?.warmUpStepIds], [LAST, null, null, []]);
		}
	});
	it("holds the first step as the next one when the plan did not start", () => {
		const shown = card({ messages: [learner("m1", LAST)] });
		assert.deepEqual([shown?.current, shown?.next?.id, shown?.warmUpStepIds], [null, "a", []]);
	});
	it("ignores the steps that a changed plan dropped", () => {
		const shown = card({ tree: plan(["a", "z"], [["a", "z"]]) });
		assert.deepEqual([shown?.current?.id, shown?.next?.id, shown?.warmUpStepIds], ["a", "z", ["a"]]);
	});
});

describe("lastChatTarget", () => {
	const target = (messages: LhMessage[]) => lastChatTarget(messages, projectView(messages));
	it("is the last message that the transcript can show", () => {
		assert.deepEqual(target(LESSON), { kind: "first", messageId: "m2" });
		assert.deepEqual(target([...LESSON, tutor("m4", LAST, "", "b")]), { kind: "first", messageId: "m2" }, "an open question has no anchor");
	});
	it("is the last one of three", () => {
		assert.deepEqual(target([...LESSON, tutor("m4", LAST, "About c", "c")]), { kind: "first", messageId: "m4" });
	});
	it("is null when no message shows (error state)", () => {
		assert.equal(target([learner("m1", LAST)]), null);
		assert.equal(target([]), null);
	});
});
