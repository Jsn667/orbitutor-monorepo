/**
 * "Show in chat" in packages/core (step-chat-target.ts, slice L4,
 * docs/practice/PLAN.md 4.1 and 4.7): the message anchors of a transcript
 * and the message that a plan step opens at.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PlanTree } from "@orbitutor/core/contracts";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { messageAnchorParts, partAnchorId, stepChatTarget } from "@orbitutor/core/step-chat-target";
import { projectView } from "@orbitutor/core/view";

const tree: PlanTree = {
	version: 1,
	nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }, { id: "c", title: "C" }],
	edges: [],
};
const user = (id: string) => ({ id, role: "user", content: "An answer.", timestamp: 0 }) as unknown as LhMessage;
const teacher = (id: string, content: unknown[]) => ({ id, role: "assistant", content, stopReason: "stop", timestamp: 0 }) as unknown as LhMessage;
const text = (value: string) => ({ type: "text", text: value });
const quiz = (id: string, nodeId?: string) => ({ type: "toolCall", id, name: "quiz", arguments: { question: "Q?", nodeId } });
const prose = (id: string) => teacher(id, [text(`Text of ${id}.`)]);
const answered = (callId: string) =>
	({ id: `r_${callId}`, role: "toolResult", toolCallId: callId, toolName: "quiz", content: [text("ok")], details: { kind: "answer" }, isError: false, timestamp: 0 }) as unknown as LhMessage;
const target = (messages: LhMessage[], stepId: string, shown = messages) => stepChatTarget(tree, messages, projectView(shown), stepId);

describe("messageAnchorParts", () => {
	it("anchors a message at its first text, also when a question comes first", () => {
		const view = projectView([teacher("m1", [quiz("q1", "a"), text(" "), text("First."), text("Second.")]), answered("q1")]);
		assert.equal(messageAnchorParts(view).get("m1")!.text, "First.");
	});

	it("anchors a message with no text at its first answered question", () => {
		const view = projectView([teacher("m1", [quiz("q1", "a"), quiz("q2", "a")]), answered("q1"), answered("q2")]);
		assert.equal(messageAnchorParts(view).get("m1")!.toolCallId, "q1");
	});

	it("gives no anchor to an open question, another tool or a learner message", () => {
		const view = projectView([
			user("u1"),
			teacher("m1", [quiz("q1", "a")]),
			teacher("m2", [{ type: "toolCall", id: "t1", name: "web_search", arguments: {} }]),
			{ ...answered("t1"), toolName: "web_search" } as LhMessage,
		]);
		assert.deepEqual([...messageAnchorParts(view).keys()], []);
	});
});

describe("messageAnchorParts edges", () => {
	it("uses the answered question of a message with only blank text", () => {
		const view = projectView([teacher("m1", [text("  \n"), quiz("q1", "a")]), answered("q1")]);
		assert.equal(messageAnchorParts(view).get("m1")!.toolCallId, "q1");
	});

	it("gives no anchor to a question whose call failed", () => {
		const failed = { ...answered("q1"), isError: true } as LhMessage;
		assert.equal(messageAnchorParts(projectView([teacher("m1", [quiz("q1", "a")]), failed])).size, 0);
	});

	it("keeps one anchor for each message of one group", () => {
		const view = projectView([teacher("m1", [quiz("q1", "a")]), answered("q1"), prose("m2"), teacher("m3", [quiz("q3", "a")]), answered("q3")]);
		assert.equal(view.length, 1, "one group");
		const anchors = messageAnchorParts(view);
		assert.deepEqual([...anchors.keys()].sort(), ["m1", "m2", "m3"]);
		assert.equal(anchors.get("m3")!.toolCallId, "q3");
	});
});

describe("partAnchorId", () => {
	/** The DOM ids of all parts, in screen order; "-" for a part with none. */
	const domIds = (messages: LhMessage[]) => {
		const view = projectView(messages);
		const anchors = messageAnchorParts(view);
		return view.flatMap((m) => m.parts).filter((p) => p.type !== "step-start").map((p) => partAnchorId(anchors, p) ?? "-");
	};

	it("gives the message id to the first text only", () => {
		assert.deepEqual(domIds([teacher("m1", [quiz("q1", "a"), text("First."), text("Second.")]), answered("q1")]), ["-", "message-m1", "-"]);
	});

	it("gives the message id to the first answered question of a message with no text", () => {
		assert.deepEqual(domIds([teacher("m1", [quiz("q1", "a"), quiz("q2", "a")]), answered("q1"), answered("q2")]), ["message-m1", "-"]);
		assert.deepEqual(domIds([teacher("m1", [quiz("q1", "a"), quiz("q2", "a")]), answered("q2")]), ["-", "message-m1"], "the first question is open");
	});

	it("gives no id to a learner message, an open question or another tool", () => {
		const search = { type: "toolCall", id: "t1", name: "web_search", arguments: {} };
		assert.deepEqual(domIds([user("u1"), teacher("m1", [search, quiz("q1", "a")])]), ["-", "-", "-"]);
	});
});

describe("stepChatTarget", () => {
	it("is the first message of the step span", () => {
		const messages = [prose("m0"), teacher("m1", [text("A."), quiz("q1", "a")]), answered("q1"), prose("m2"), teacher("m3", [text("B."), quiz("q2", "b")])];
		assert.deepEqual(target(messages, "a"), { kind: "first", messageId: "m1" });
		assert.deepEqual(target(messages, "b"), { kind: "first", messageId: "m3" });
	});

	it("is the question card when the first message has no text", () => {
		const messages = [prose("m0"), teacher("m1", [quiz("q1", "a")]), answered("q1"), prose("m2")];
		assert.deepEqual(target(messages, "a"), { kind: "first", messageId: "m1" });
	});

	it("is null for a step with no teach call or not in the plan (error state: no span)", () => {
		const messages = [prose("m0"), teacher("m1", [text("A."), quiz("q1", "a")])];
		assert.equal(target(messages, "c"), null);
		assert.equal(target(messages, "gone"), null);
	});

	it("is the next message of the span when the first one does not show", () => {
		const messages = [prose("m0"), teacher("m1", [text("A."), quiz("q1", "a")]), user("u1"), prose("m2"), teacher("m3", [text("B."), quiz("q2", "b")])];
		const shown = messages.filter((m) => m.id !== "m1");
		assert.deepEqual(target(messages, "a", shown), { kind: "nearest", messageId: "m2" }, "m0 is nearer, but it is not in the span");
	});

	it("is the closest message outside the span when the span does not show; the later one wins a tie", () => {
		const messages = [prose("m0"), user("u0"), teacher("m1", [text("A."), quiz("q1", "a")]), teacher("m2", [text("B."), quiz("q2", "b")]), prose("m3")];
		const without = (...ids: string[]) => messages.filter((m) => !ids.includes(m.id));
		assert.deepEqual(target(messages, "a", without("m1")), { kind: "nearest", messageId: "m2" });
		assert.deepEqual(target(messages, "a", without("m1", "m2")), { kind: "nearest", messageId: "m3" }, "a tie");
		assert.deepEqual(target(messages, "a", without("m1", "m2", "m3")), { kind: "nearest", messageId: "m0" });
		assert.deepEqual(target([...messages.slice(0, 1), ...messages.slice(2)], "a", without("m1", "m2")), { kind: "nearest", messageId: "m0" }, "the earlier one is closer");
	});

	it("is the first shown message of the span, not a later one", () => {
		const messages = [teacher("m1", [text("A."), quiz("q1", "a")]), prose("m2"), prose("m3"), prose("m4")];
		assert.deepEqual(target(messages, "a", messages.slice(1)), { kind: "nearest", messageId: "m2" });
	});

	it("does not count the first message of the next step as a part of the span", () => {
		const messages = [prose("m0"), teacher("m1", [text("A."), quiz("q1", "a")]), user("u1"), teacher("m2", [text("B."), quiz("q2", "b")])];
		const shown = messages.filter((m) => m.id !== "m1");
		assert.deepEqual(target(messages, "a", shown), { kind: "nearest", messageId: "m0" }, "m0 is 1 away, m2 is 2 away");
	});

	it("is the same message for two steps that start in one message", () => {
		const messages = [prose("m0"), teacher("m1", [text("Both."), quiz("q1", "a"), quiz("q2", "b")]), prose("m2")];
		assert.deepEqual(target(messages, "a"), { kind: "first", messageId: "m1" });
		assert.deepEqual(target(messages, "b"), { kind: "first", messageId: "m1" });
	});

	it("is the first visit when the lesson comes back to the step", () => {
		const messages = [teacher("m1", [text("A."), quiz("q1", "a")]), teacher("m2", [text("B."), quiz("q2", "b")]), teacher("m3", [text("A again."), quiz("q3", "a")])];
		assert.deepEqual(target(messages, "a"), { kind: "first", messageId: "m1" });
	});

	it("is the nearest message while the first question of the step is open and has no text", () => {
		const messages = [prose("m0"), teacher("m1", [quiz("q1", "a")])];
		assert.deepEqual(target(messages, "a"), { kind: "nearest", messageId: "m0" });
	});

	it("is null when no message shows", () => {
		assert.equal(target([teacher("m1", [quiz("q1", "a")])], "a"), null);
	});
});
