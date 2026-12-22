import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { copyPracticeSource, newPracticeContextMessage, parsePracticeSource, practicePrompt } from "@orbitutor/core/practice-source";
import { concludeTool, createPracticeGate, problemTool } from "../src/agent/tools/practice.ts";

// Slice L5 (docs/practice/PLAN.md 4.8): a warm-up is a practice from plan
// steps with at most 3 problems. The limit is on the practice source.

const PROBLEM = { statement: "Why two bulges?", mode: "recall", modelSolution: "Two sides." } as const;
const CONCLUDE = { outcome: "solved", verdict: "Good.", rung: null, missClass: null, retest: false } as const;

const call = (id: string, name: string, args: unknown, isError = false): LhMessage[] => [
	{ id: `a-${id}`, role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }], stopReason: "toolUse", timestamp: 1 },
	{ id: `r-${id}`, role: "toolResult", toolCallId: id, toolName: name, content: [], isError, timestamp: 2 },
] as unknown as LhMessage[];
const done = (n: number, outcome = "solved") => [...call(`p${n}`, "problem", PROBLEM), ...call(`c${n}`, "conclude", { ...CONCLUDE, outcome })];
const gateOf = (messages: LhMessage[], maxProblems?: number) =>
	createPracticeGate({
		chatId: "c",
		chatStore: { getChat: () => ({ messages, kind: "practice", practiceSource: { stepIds: ["a"], ...(maxProblems === undefined ? {} : { maxProblems }) } }) },
	});
const pose = (gate: ReturnType<typeof gateOf>) => problemTool(gate).execute("x", PROBLEM as never);

describe("the problem limit of a practice source", () => {
	const source = { lessonChatId: "chat_1", stepIds: ["a"] };

	it("parses a limit from 1 to 10", () => {
		for (const maxProblems of [1, 3, 10]) assert.deepEqual(parsePracticeSource({ ...source, maxProblems }), { ...source, maxProblems });
		assert.deepEqual(parsePracticeSource(source), source);
	});
	it("refuses a limit that is not valid (error state)", () => {
		for (const maxProblems of [0, -1, 11, 1.5, "3", null, Number.NaN]) assert.equal(parsePracticeSource({ ...source, maxProblems }), null, String(maxProblems));
	});
	it("keeps the limit in a copy, and adds none", () => {
		const copy = copyPracticeSource({ ...source, maxProblems: 3 });
		assert.deepEqual(copy, { ...source, maxProblems: 3 });
		assert.deepEqual(copyPracticeSource(source), source);
		assert.notEqual(copyPracticeSource(source).stepIds, source.stepIds);
	});
	it("tells the model the limit in the context and in the first message", () => {
		const step = { id: "a", title: "A", excerpt: "", propositions: [] };
		assert.match(String(newPracticeContextMessage("Tides", [step], [], 3).content), /at most 3 problems/);
		assert.doesNotMatch(String(newPracticeContextMessage("Tides", [step], []).content), /at most/);
		assert.equal(practicePrompt(["A"], 3), 'Practice the step "A" with me. Give me at most 3 problems.');
		assert.equal(practicePrompt(["A", "B"], 1), "Practice these steps of the lesson with me: A, B. Give me at most 1 problem.");
		assert.equal(practicePrompt(["A"]), 'Practice the step "A" with me.');
	});
});

describe("the problem tool with a limit", () => {
	it("accepts the third problem and refuses the fourth", async () => {
		assert.equal((await pose(gateOf([...done(1), ...done(2)], 3))).isError, undefined);
		const gate = gateOf([...done(1), ...done(2), ...done(3)], 3);
		const refused = await pose(gate);
		assert.equal(refused.isError, true);
		assert.match((refused.details as { problems: string[] }).problems[0]!, /limit of 3/);
		assert.equal(gate.problemActive, false);
	});
	it("counts a dismissed problem, not a pose that failed", async () => {
		assert.equal((await pose(gateOf(done(1, "dismissed"), 1))).isError, true);
		assert.equal((await pose(gateOf(call("p1", "problem", PROBLEM, true), 1))).isError, undefined);
	});
	it("counts the problems of the same turn", async () => {
		const gate = gateOf([], 1);
		assert.equal((await pose(gate)).isError, undefined);
		await concludeTool(gate).execute("y", CONCLUDE as never);
		assert.equal((await pose(gate)).isError, true);
	});
	it("has no limit in other sessions", async () => {
		const many = Array.from({ length: 12 }, (_, i) => done(i)).flat();
		assert.equal((await pose(gateOf(many))).isError, undefined);
	});
});
