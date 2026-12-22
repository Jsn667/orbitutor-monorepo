/**
 * Slice L4: "Show in chat" on the step card (src/components/show-in-chat.tsx
 * and lesson-plan.tsx, docs/practice/PLAN.md 4.7): it closes the plan view,
 * scrolls the transcript to the step and highlights the message. Each error
 * state has a message.
 */
import React, { act, useRef, useState } from "react";
import assert from "node:assert/strict";
import { after, afterEach, it, mock } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { STEP_LESSON_DELETED, STEP_NEAREST_MESSAGE, STEP_NOT_IN_CHAT, STEP_SCROLL_FAILED, messageAnchorId, projectView, type LhMessage } from "@orbitutor/core";
import { InteractionLayersProvider } from "../src/components/interaction-layers.tsx";
import { LessonPlan } from "../src/components/lesson-plan.tsx";
import { revealMessage, type SessionScrollContext } from "../src/components/session-navigation.tsx";
import { TestRouter, testRouter } from "./helpers/test-router.tsx";
import { installModalDom } from "./helpers/modal-dom.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
after(installModalDom(dom));

const TREE = { version: 1, nodes: [{ id: "a", title: "Alpha" }, { id: "b", title: "Beta" }, { id: "c", title: "Gamma" }], edges: [] };
const teacher = (id: string, content: unknown[]) => ({ id, role: "assistant", content, stopReason: "stop", timestamp: 0 }) as unknown as LhMessage;
const result = (toolCallId: string, toolName: string, details: unknown) =>
	({ id: `r_${toolCallId}`, role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: "ok" }], details, isError: false, timestamp: 0 }) as unknown as LhMessage;
const quiz = (id: string, nodeId: string) => ({ type: "toolCall", id, name: "quiz", arguments: { nodeId } });
const native = [
	teacher("m0", [{ type: "text", text: "Plan." }, { type: "toolCall", id: "p1", name: "plan_init", arguments: {} }]),
	result("p1", "plan_init", { ok: true, tree: TREE }),
	teacher("m1", [{ type: "text", text: "Alpha text." }, quiz("q1", "a")]),
	result("q1", "quiz", { kind: "answer" }),
	teacher("m2", [{ type: "text", text: "Beta text." }, quiz("q2", "b")]),
];

let root: Root | undefined;
let steps: () => Response | Promise<Response>;
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (url: string) => (String(url).startsWith("/api/practice/steps") ? steps() : Response.json({}, { status: 404 }))) as typeof fetch;
after(() => void (globalThis.fetch = originalFetch));
afterEach(async () => {
	await act(async () => root?.unmount());
	root = undefined;
	await new Promise((resolve) => setTimeout(resolve, 5));
	document.body.innerHTML = "";
});

let scrolls: number[];
let stops: number;

/** The plan view over a transcript that draws the messages `drawn`. */
function Lesson({ drawn, shown, chatId = "chat_1" }: { drawn: string[]; shown: LhMessage[]; chatId?: string }) {
	const [open, setOpen] = useState(true);
	const [transcript, setTranscript] = useState<HTMLElement | null>(null);
	const main = useRef<HTMLElement | null>(null);
	const scrollRef = useRef<SessionScrollContext | null>(null);
	scrollRef.current = { scrollRef: main, stopScroll: () => void stops++ } as unknown as SessionScrollContext;
	return (
		<div>
			<div ref={setTranscript}>
				<div ref={(el) => {
					main.current = el;
					if (el) el.scrollTop = 0;
					if (el) el.scrollTo = ((options: ScrollToOptions) => void scrolls.push(options.top!)) as typeof el.scrollTo;
				}}>
					{drawn.map((id, i) => (
						<p key={id} id={messageAnchorId(id)} ref={(el) => { if (el) el.getBoundingClientRect = () => ({ top: 100 * (i + 1) }) as DOMRect; }}>{id}</p>
					))}
				</div>
			</div>
			<LessonPlan open={open} messages={projectView(shown)} nativeMessages={native} chatId={chatId} transcript={transcript} scrollRef={scrollRef} onClose={() => setOpen(false)} />
		</div>
	);
}

async function mount({ drawn = ["m0", "m1", "m2"], shown = native, answer = () => Response.json({ lessonChatId: "chat_1", steps: [] }) }: { drawn?: string[]; shown?: LhMessage[]; answer?: () => Response | Promise<Response> } = {}) {
	scrolls = [];
	stops = 0;
	steps = answer;
	dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await render({ drawn, shown });
}
const render = (props: Parameters<typeof Lesson>[0]) =>
	act(async () => root!.render(<TestRouter router={testRouter().router}><InteractionLayersProvider><Lesson {...props} /></InteractionLayersProvider></TestRouter>));
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
async function click(id: string) {
	const el = find(id);
	assert.ok(el, `${id} is there`);
	await act(async () => el.click());
}
const spotlit = () => [...document.querySelectorAll(".lh-source-highlight")].map((el) => el.id);

it("closes the plan view, scrolls to the first message of the step and highlights it", async () => {
	await mount();
	await click("plan-step-target-a");
	await click("step-card-show-in-chat");
	assert.ok(!find("plan-popup"), "no plan-popup");
	assert.deepEqual(scrolls, [200 - 16]);
	assert.ok(stops > 0, "the transcript does not follow the end");
	assert.deepEqual(spotlit(), ["message-m1"]);
	assert.ok(!find("show-in-chat-notice"), "no show-in-chat-notice");
});

it("says that the step is not in the chat yet, with no button (error state: no teach call)", async () => {
	await mount();
	await click("plan-step-target-c");
	assert.equal(find("step-card-no-chat")!.textContent, STEP_NOT_IN_CHAT);
	assert.ok(!find("step-card-show-in-chat"), "no step-card-show-in-chat");
	assert.ok(find("plan-popup"));
});

it("goes to the nearest message and says so (error state: the first message does not show)", async () => {
	await mount({ drawn: ["m0", "m2"], shown: native.filter((m) => m.id !== "m1") });
	await click("plan-step-target-a");
	await click("step-card-show-in-chat");
	assert.deepEqual(spotlit(), ["message-m2"]);
	assert.equal(find("show-in-chat-notice")!.textContent, STEP_NEAREST_MESSAGE);
	// m2 is at 200 (m0, m2). The notice is over the first 96 px, so the message is under it.
	assert.deepEqual(scrolls, [200 - 96]);
	await act(async () => find("show-in-chat-notice")!.querySelector("button")!.click());
	assert.ok(!find("show-in-chat-notice"), "no show-in-chat-notice");
});

it("says that it could not scroll (error state: the transcript does not draw the message)", async () => {
	await mount({ drawn: ["m0"] });
	await click("plan-step-target-a");
	await click("step-card-show-in-chat");
	assert.deepEqual(scrolls, []);
	assert.equal(find("show-in-chat-notice")!.textContent, STEP_SCROLL_FAILED);
});

it("says that the lesson was deleted, with no button (error state)", async () => {
	await mount({ answer: () => Response.json({ error: "The lesson does not exist." }, { status: 404 }) });
	await click("plan-step-target-a");
	// One message, not also "could not load".
	assert.equal(find("step-card-load-error")!.textContent, STEP_LESSON_DELETED);
	assert.ok(!find("step-card-no-chat"), "no step-card-no-chat");
	assert.doesNotMatch(document.body.textContent!, /could not load/);
	assert.ok(!find("step-card-show-in-chat"), "no step-card-show-in-chat");
});

it("still works when the strength read fails for another reason", async () => {
	await mount({ answer: () => Response.json({ error: "x" }, { status: 500 }) });
	await click("plan-step-target-a");
	assert.ok(find("step-card-show-in-chat"));
});

it("works while the strengths load and after their read failed", async () => {
	for (const [answer, state] of [
		[() => new Promise<Response>(() => {}), "step-card-loading"],
		[() => new Response(null, { status: 500 }), "step-card-load-error"],
	] as const) {
		await mount({ answer });
		await click("plan-step-target-a");
		assert.ok(find(state), state);
		await click("step-card-show-in-chat");
		assert.ok(!find("plan-popup"), "no plan-popup");
		assert.deepEqual(spotlit(), ["message-m1"]);
		await act(async () => root!.unmount());
		root = undefined;
		document.body.innerHTML = "";
	}
});

it("removes the highlight and the notice after a time", async () => {
	await mount({ drawn: ["m0", "m2"], shown: native.filter((m) => m.id !== "m1") });
	await click("plan-step-target-a");
	mock.timers.enable({ apis: ["setTimeout"] });
	try {
		await click("step-card-show-in-chat");
		assert.deepEqual(spotlit(), ["message-m2"]);
		assert.ok(find("show-in-chat-notice"));
		await act(async () => mock.timers.tick(60_000));
		assert.deepEqual(spotlit(), []);
		assert.ok(!find("show-in-chat-notice"), "no show-in-chat-notice");
	} finally {
		mock.timers.reset();
	}
});

it("does not show the notice of one lesson in another lesson", async () => {
	const drawn = ["m0"];
	await mount({ drawn });
	await click("plan-step-target-a");
	await click("step-card-show-in-chat");
	assert.ok(find("show-in-chat-notice"));
	await render({ drawn, shown: native, chatId: "chat_2" });
	assert.ok(!find("show-in-chat-notice"), "no show-in-chat-notice");
});

it("closes the plan view also when it cannot scroll, so the message is not under it", async () => {
	await mount({ drawn: ["m0"] });
	await click("plan-step-target-a");
	await click("step-card-show-in-chat");
	assert.ok(!find("plan-popup"), "no plan-popup");
});

it("does not reveal a message that is outside the transcript, or with no transcript", () => {
	document.body.innerHTML = `<div id="transcript"></div><p id="${messageAnchorId("m1")}">Another panel.</p>`;
	assert.equal(revealMessage("m1", document.getElementById("transcript"), null), false);
	assert.equal(revealMessage("m1", null, null), false);
	assert.deepEqual(spotlit(), []);
});

it("keeps the highlight for its full time when the learner jumps to the same step again", async () => {
	await mount();
	mock.timers.enable({ apis: ["setTimeout"] });
	try {
		const transcript = document.getElementById("message-m1")!.parentElement!;
		assert.equal(revealMessage("m1", transcript, null), true);
		mock.timers.tick(1_500);
		assert.equal(revealMessage("m1", transcript, null), true);
		mock.timers.tick(1_900);
		assert.deepEqual(spotlit(), ["message-m1"]);
		mock.timers.tick(200);
		assert.deepEqual(spotlit(), []);
	} finally {
		mock.timers.reset();
	}
});
