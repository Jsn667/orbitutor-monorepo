/**
 * Slice L2: the step card and practice from plan steps in the plan popup
 * (src/components/plan-practice.tsx, docs/practice/PLAN.md 4.6 and 4.7).
 */
import React, { act } from "react";
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { PlanTree } from "@orbitutor/core/contracts";
import type { PracticeStepView } from "@orbitutor/core/practice-steps";
import { InteractionLayersProvider } from "../src/components/interaction-layers.tsx";
import { PlanPopup } from "../src/components/plan-block.tsx";
import { blockLayout, chartMeasure } from "../src/components/plan-layout.ts";
import {
	PRACTICE_CONNECTION_ERROR,
	PRACTICE_START_ERROR,
	PlanPracticeBar,
	PlanStepLayer,
	StepCard,
	requestStepPractice,
	usePlanPractice,
	type PlanPractice,
} from "../src/components/plan-practice.tsx";
import { readOpeningPrompt } from "../src/components/opening-prompt.ts";
import { TestRouter, testRouter } from "./helpers/test-router.tsx";
import { installModalDom } from "./helpers/modal-dom.ts";

const dom = parseHTML("<html><body></body></html>");
const storage = new Map<string, string>();
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
	sessionStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) },
});

const restoreModalDom = installModalDom(dom);
after(() => restoreModalDom());

const NOW = new Date(2026, 11, 1, 10).getTime();
const at = (days: number) => new Date(NOW + days * 86_400_000).toISOString();
const view = (stepId: string, dueDays: number, sessions = 0, level: PracticeStepView["level"] = "new"): PracticeStepView => ({ stepId, level, completedAt: null, dueAt: at(dueDays), sessions });
/** A view due relative to the real clock (the mounted card reads Date.now()). */
const liveView = (stepId: string, dueDays: number, sessions = 0, level: PracticeStepView["level"] = "new"): PracticeStepView => ({ ...view(stepId, 0, sessions, level), dueAt: new Date(Date.now() + dueDays * 86_400_000).toISOString() });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("requestStepPractice", () => {
	const source = { lessonChatId: "chat_1", stepIds: ["a"] };

	it("makes the session with the source and keeps the first message for the chat page", async () => {
		const sent: { url: string; init?: RequestInit }[] = [];
		const outcome = await requestStepPractice(async (url, init) => {
			sent.push({ url: String(url), init });
			return json({ id: "chat_p1", title: "Practice: A" });
		}, source, "Practice the step \"A\" with me.");
		assert.deepEqual(outcome, { kind: "open", id: "chat_p1", path: "/chat/chat_p1" });
		assert.equal(sent[0]!.url, "/api/chats");
		assert.equal(sent[0]!.init!.method, "POST");
		assert.deepEqual(JSON.parse(String(sent[0]!.init!.body)), { title: "Practice the step \"A\" with me.", kind: "practice", practiceSource: source });
		assert.equal(readOpeningPrompt("chat_p1"), "Practice the step \"A\" with me.");
	});

	it("asks for the model setup on the server's setup envelope (error state: no model access)", async () => {
		const outcome = await requestStepPractice(async () => json({ error: "No model configured", code: "models_not_configured", missing: ["strong"] }, 503), source, "p");
		assert.deepEqual(outcome, { kind: "setup" });
	});

	it("deletes the session when its first message cannot be kept, so no empty practice stays (error state)", async () => {
		const sent: string[] = [];
		const keep = sessionStorage.setItem;
		sessionStorage.setItem = () => { throw new Error("QuotaExceededError"); };
		try {
			for (const deleted of [() => json({ ok: true }), () => { throw new TypeError("fetch failed"); }]) {
				const outcome = await requestStepPractice(async (url, init) => {
					sent.push(`${init?.method} ${String(url)}`);
					return init?.method === "DELETE" ? deleted() : json({ id: "chat_p2" });
				}, source, "p");
				assert.deepEqual(outcome, { kind: "error", message: PRACTICE_START_ERROR });
			}
		} finally {
			sessionStorage.setItem = keep;
		}
		assert.deepEqual(sent.slice(0, 2), ["POST /api/chats", "DELETE /api/chats/chat_p2?mode=preserve-graph"]);
	});

	it("shows the server's known texts, and a clear text for anything else (error states)", async () => {
		for (const text of ["A step is no longer in the lesson plan. Open the plan again.", "The lesson does not exist.", "The practice could not start. Try again.", "The practice steps are not valid."]) {
			assert.deepEqual(await requestStepPractice(async () => json({ error: text }, 409), source, "p"), { kind: "error", message: text });
		}
		assert.deepEqual(await requestStepPractice(async () => json({ error: "stack trace at line 3" }, 500), source, "p"), { kind: "error", message: PRACTICE_START_ERROR });
		assert.deepEqual(await requestStepPractice(async () => new Response("<html>", { status: 502 }), source, "p"), { kind: "error", message: PRACTICE_START_ERROR });
		assert.deepEqual(await requestStepPractice(async () => json({ error: "x" }, 503), source, "p"), { kind: "error", message: PRACTICE_START_ERROR });
		assert.deepEqual(await requestStepPractice(async () => json({ id: "../x" }), source, "p"), { kind: "error", message: PRACTICE_START_ERROR });
		assert.deepEqual(await requestStepPractice(async () => { throw new TypeError("fetch failed"); }, source, "p"), { kind: "error", message: PRACTICE_CONNECTION_ERROR });
	});
});

describe("StepCard", () => {
	const node = { id: "a", title: "Uneven pull", summary: "The near side is pulled more." };
	const render = (v: PracticeStepView | undefined, error: string | null = null) =>
		renderToStaticMarkup(<InteractionLayersProvider><StepCard node={node} view={v} busy={false} error={error} onPractice={() => {}} onClose={() => {}} now={NOW} /></InteractionLayersProvider>);

	it("shows the title, the summary, the ring, the due text, the sessions and the practice button", () => {
		const html = render(view("a", 1, 0));
		assert.match(html, /data-testid="step-card-title">Uneven pull</);
		assert.match(html, /data-testid="step-card-summary">The near side is pulled more\.</);
		assert.match(html, /data-testid="ring-icon" data-level="new"/);
		assert.match(html, /New · Due tomorrow/);
		assert.match(html, /data-testid="step-card-sessions">No practice sessions yet</);
		assert.match(html, /data-testid="step-card-practice"[^>]*>Practice this step</);
		assert.doesNotMatch(html, /step-card-error/);
	});

	it("counts the sessions", () => {
		assert.match(render(view("a", 3, 1, "okay")), />1 practice session</);
		assert.match(render(view("a", 3, 4, "strong")), />4 practice sessions</);
	});

	it("shows no practice button for a step that is not complete", () => {
		const html = render(undefined);
		assert.doesNotMatch(html, /step-card-practice/);
		assert.match(html, /Practice opens when the lesson moves past this step\./);
	});

	it("shows a start error", () => {
		assert.match(render(view("a", 1), "The lesson does not exist."), /role="alert"[^>]*data-testid="step-card-error">The lesson does not exist\.</);
	});
});

describe("PlanStepLayer", () => {
	const nodes = [{ id: "a", title: "Alpha" }, { id: "b", title: "Beta" }];
	const layout = blockLayout(nodes, [{ from: "a", to: "b" }], chartMeasure);

	it("puts a click target on each step at its box", () => {
		const practice: PlanPractice = { chatId: "c", tree: null, strength: { views: new Map(), error: null }, selected: null, select: () => {} };
		const html = renderToStaticMarkup(<PlanStepLayer practice={practice} layout={layout} nodes={nodes} pad={4} />);
		const x = layout.x.get("a")! - (layout.originX - 4);
		const y = layout.y.get("a")! - (layout.originY - 4);
		assert.match(html, new RegExp(`aria-label="Open the card of the step Alpha"[^>]*data-testid="plan-step-target-a"[^>]*style="left:${x}px;top:${y}px;width:${layout.nodeW.get("a")}px;height:${layout.nodeH.get("a")}px"`));
		assert.match(html, /data-testid="plan-step-target-b"/);
		assert.doesNotMatch(html, /plan-ring-/, "no complete step: no ring");
	});
});

describe("PlanPracticeBar in a mounted popup", () => {
	const tree: PlanTree = {
		version: 1,
		nodes: [{ id: "a", title: "Uneven pull", summary: "Near side." }, { id: "b", title: "Two bulges" }, { id: "c", title: "Spring tides" }],
		edges: [],
	};
	let calls: { url: string; method?: string; body?: unknown }[] = [];
	let stepsAnswer: () => Response | Promise<Response>;
	let modelsAnswer: () => Response;
	let chatsAnswer: () => Response | Promise<Response> = () => json({ id: "chat_p9", title: "x" });
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
		if (String(url).startsWith("/api/practice/steps")) return stepsAnswer();
		if (String(url) === "/api/models") return modelsAnswer();
		if (String(url) === "/api/chats") return chatsAnswer();
		return json({ error: "no" }, 404);
	}) as typeof fetch;
	after(() => {
		globalThis.fetch = originalFetch;
	});

	let root: Root | undefined;
	let router = testRouter();
	beforeEach(() => {
		calls = [];
		router = testRouter();
		stepsAnswer = () => json({ lessonChatId: "chat_1", steps: [liveView("a", 2), liveView("b", -1, 2, "weak")] });
		modelsAnswer = () => json({ error: "no" }, 404);
		chatsAnswer = () => json({ id: "chat_p9", title: "x" });
	});
	afterEach(async () => {
		await act(async () => root?.unmount());
		root = undefined;
	});

	function Popup({ chatId }: { chatId: string }) {
		const practice = usePlanPractice(chatId, tree);
		const layout = blockLayout(tree.nodes, tree.edges, chartMeasure);
		return (
			<div>
				<PlanPracticeBar practice={practice} />
				<PlanStepLayer practice={practice} layout={layout} nodes={tree.nodes} pad={4} />
			</div>
		);
	}

	async function mount(chatId = "chat_1") {
		const host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		await act(async () => root!.render(<TestRouter router={router.router}><InteractionLayersProvider><Popup chatId={chatId} /></InteractionLayersProvider></TestRouter>));
		return host;
	}
	const click = async (host: Element, testId: string) => {
		const el = host.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
		assert.ok(el, `${testId} is there`);
		await act(async () => el.click());
	};

	it("opens the card of a clicked step, and closes it", async () => {
		const host = await mount();
		assert.equal(host.querySelectorAll('[data-testid="step-card"]').length, 0);
		await click(host, "plan-step-target-b");
		assert.equal(host.querySelector('[data-testid="step-card-title"]')!.textContent, "Two bulges");
		assert.match(host.querySelector('[data-testid="step-card-strength"]')!.textContent!, /Weak · Overdue by 1 day/);
		assert.equal(host.querySelector('[data-testid="step-card-sessions"]')!.textContent, "2 practice sessions");
		await click(host, "step-card-close");
		assert.equal(host.querySelectorAll('[data-testid="step-card"]').length, 0);
	});

	it("shows the read error in the card, not \"not complete\", when the strengths did not load (error state)", async () => {
		stepsAnswer = () => json({ error: "x" }, 500);
		const host = await mount();
		await click(host, "plan-step-target-a");
		assert.equal(host.querySelector('[data-testid="step-card-load-error"]')?.textContent, "Step strength could not load.");
		assert.equal(host.querySelectorAll('[data-testid="step-card-not-complete"]').length, 0);
	});

	it("says nothing about the step while the strengths load, and then shows the practice button", async () => {
		let answer!: (res: Response) => void;
		stepsAnswer = () => new Promise<Response>((resolve) => { answer = resolve; });
		const host = await mount();
		await click(host, "plan-step-target-a");
		assert.equal(host.querySelectorAll('[data-testid="step-card-not-complete"]').length, 0);
		assert.equal(host.querySelector('[data-testid="step-card-loading"]')?.textContent, "Loading…");
		await act(async () => answer(json({ lessonChatId: "chat_1", steps: [liveView("a", 2)] })));
		assert.ok(host.querySelector('[data-testid="step-card-practice"]'));
		assert.equal(host.querySelectorAll('[data-testid="step-card-loading"]').length, 0);
	});

	it("does not open the practice after the plan closed during a slow start, and deletes it", async () => {
		let answer!: (res: Response) => void;
		chatsAnswer = () => new Promise<Response>((resolve) => { answer = resolve; });
		const host = await mount();
		await click(host, "plan-practice-topic");
		await act(async () => root!.unmount());
		root = undefined;
		await act(async () => answer(json({ id: "chat_late" })));
		assert.deepEqual(router.pushes, []);
		assert.ok(calls.some((c) => c.method === "DELETE" && c.url === "/api/chats/chat_late?mode=preserve-graph"));
		assert.equal(readOpeningPrompt("chat_late"), undefined);
	});

	describe("inside the plan view", () => {
		let closes = 0;
		const messages = [{ parts: [{ type: "tool-plan_init", state: "output-available", output: { ok: true, tree } }] }];
		async function mountPlan() {
			closes = 0;
			// A viewport of 800 x 600, so that the view can zoom and pan.
			Object.assign(globalThis, { ResizeObserver: class { cb: () => void; constructor(cb: () => void) { this.cb = cb; } observe() { this.cb(); } disconnect() {} } });
			for (const [key, value] of [["clientWidth", 800], ["clientHeight", 600]] as const) Object.defineProperty(dom.window.HTMLElement.prototype, key, { configurable: true, get: () => value });
			const host = document.createElement("div");
			document.body.appendChild(host);
			root = createRoot(host);
			await act(async () => root!.render(<TestRouter router={router.router}><InteractionLayersProvider><PlanPopup messages={messages as never} chatId="chat_1" onClose={() => { closes++; }} /></InteractionLayersProvider></TestRouter>));
			return host;
		}
		const fire = async (target: Element, type: string, props: Record<string, unknown>) => {
			const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
			for (const [key, value] of Object.entries(props)) Object.defineProperty(event, key, { value });
			await act(async () => void target.dispatchEvent(event as unknown as Event));
		};

		it("Escape closes the card first, and then the plan view", async () => {
			const host = await mountPlan();
			await click(host, "plan-step-target-a");
			assert.ok(host.querySelector('[data-testid="step-card"]'));
			await fire(document.body, "keydown", { key: "Escape" });
			assert.equal(host.querySelectorAll('[data-testid="step-card"]').length, 0);
			assert.equal(closes, 0, "the plan view stays open");
			await fire(document.body, "keydown", { key: "Escape" });
			assert.equal(closes, 1);
		});

		it("a drag that starts on a step pans the view; a click does not", async () => {
			const host = await mountPlan();
			const target = host.querySelector('[data-testid="plan-step-target-a"]')!;
			const moved = () => (host.querySelector('[data-testid="plan-step-targets"]')!.parentElement as HTMLElement).style.transform;
			for (let i = 0; i < 6; i++) await act(async () => (host.querySelector('[aria-label="Zoom in"]') as HTMLElement).click());
			let captures = 0;
			(dom.window.HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => void captures++;
			const before = moved();
			await fire(target, "pointerdown", { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
			await fire(target, "pointermove", { buttons: 1, pointerId: 1, clientX: 102, clientY: 101 });
			assert.deepEqual([moved(), captures], [before, 0], "a small move is still a click");
			await fire(target, "pointermove", { buttons: 1, pointerId: 1, clientX: 140, clientY: 100 });
			assert.notEqual(moved(), before);
			assert.equal(captures, 1, "the view takes the pointer, so the step gets no click");
			await fire(target, "pointerup", { pointerId: 1 });
			// The button went up outside the view, before the view took the pointer.
			const after = moved();
			await fire(target, "pointerdown", { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
			await fire(target, "pointermove", { buttons: 0, pointerId: 1, clientX: 180, clientY: 100 });
			await fire(target, "pointermove", { buttons: 1, pointerId: 1, clientX: 200, clientY: 100 });
			assert.equal(moved(), after, "no pan without a pressed button");
		});
	});

	it("starts a practice of one step and opens it", async () => {
		const host = await mount();
		await click(host, "plan-step-target-a");
		await click(host, "step-card-practice");
		const post = calls.find((c) => c.url === "/api/chats")!;
		assert.deepEqual(post.body, { title: 'Practice the step "Uneven pull" with me.', kind: "practice", practiceSource: { lessonChatId: "chat_1", stepIds: ["a"] } });
		assert.deepEqual(router.pushes, ["/chat/chat_p9"]);
	});

	it("practices the whole topic: the complete steps, most due first", async () => {
		const host = await mount();
		await click(host, "plan-practice-topic");
		const post = calls.find((c) => c.url === "/api/chats")!;
		assert.deepEqual((post.body as { practiceSource: unknown }).practiceSource, { lessonChatId: "chat_1", stepIds: ["b", "a"] });
		assert.equal((post.body as { title: string }).title, "Practice these steps of the lesson with me: \"Two bulges\", \"Uneven pull\".");
		assert.deepEqual(router.pushes, ["/chat/chat_p9"]);
	});

	it("shows the server's message in the card and stays when a step left the plan (error state)", async () => {
		chatsAnswer = () => json({ error: "A step is no longer in the lesson plan. Open the plan again." }, 409);
		const host = await mount();
		await click(host, "plan-step-target-a");
		await click(host, "step-card-practice");
		assert.equal(host.querySelector('[data-testid="step-card-error"]')!.textContent, "A step is no longer in the lesson plan. Open the plan again.");
		assert.deepEqual(router.pushes, []);
	});

	it("shows a whole-topic start error in the header", async () => {
		chatsAnswer = () => json({ error: "The practice could not start. Try again." }, 500);
		const host = await mount();
		await click(host, "plan-practice-topic");
		assert.equal(host.querySelector('[data-testid="plan-practice-error"]')!.textContent, "The practice could not start. Try again.");
	});

	it("opens the setup, not the session, without model access (error state)", async () => {
		chatsAnswer = () => json({ error: "No model configured", code: "models_not_configured", missing: ["strong"] }, 503);
		const host = await mount();
		await click(host, "plan-step-target-a");
		await click(host, "step-card-practice");
		assert.deepEqual(router.pushes, []);
		assert.equal(host.querySelectorAll('[data-testid="step-card-error"]').length, 0);
		assert.ok(document.querySelector('[data-testid="setup-close"]'), "the setup dialog is open");
	});

	it("opens the setup before any request when the catalog has no Strong model (error state)", async () => {
		modelsAnswer = () => json({ models: [], defaults: null, rolePins: {}, slots: { strong: null, cheap: null, vision: null }, providers: [] });
		const host = await mount();
		await click(host, "plan-practice-topic");
		assert.ok(document.querySelector('[data-testid="setup-close"]'), "the setup dialog is open");
		assert.ok(!calls.some((c) => c.url === "/api/chats"), "no session is made");
	});

	it("shows no whole-topic button with no complete step", async () => {
		globalThis.fetch = (async (url: string) => (String(url).startsWith("/api/practice/steps") ? json({ lessonChatId: "chat_2", steps: [] }) : json({}, 404))) as typeof fetch;
		try {
			const host = await mount("chat_2");
			assert.equal(host.querySelectorAll('[data-testid="plan-practice-topic"]').length, 0);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});
