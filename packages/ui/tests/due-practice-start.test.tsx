/**
 * Slice L3: a click on a due step of the home section starts the practice
 * through the one practice start of the step card (slice L2), and its error
 * states.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { DuePracticeControl } from "../src/components/due-practice.tsx";
import { resetDuePractice } from "../src/components/due-practice-store.ts";
import { InteractionLayersProvider } from "../src/components/interaction-layers.tsx";
import { ServerEventsProvider } from "../src/components/server-events.tsx";
import { SlowRouter, TestRouter, testRouter } from "./helpers/test-router.tsx";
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
const originalFetch = globalThis.fetch;
after(() => {
	restoreModalDom();
	globalThis.fetch = originalFetch;
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const row = { lessonChatId: "chat_1", lessonTitle: "Tides", stepId: "a", stepTitle: "Uneven pull", level: "new", dueAt: new Date(Date.now() - 86_400_000).toISOString(), sessions: 0 };

let calls: { url: string; method: string; body?: unknown }[];
let steps: unknown[];
let answer: () => Response;
let router = testRouter();
let root: Root | undefined;

beforeEach(() => {
	calls = [];
	steps = [row];
	answer = () => json({ id: "chat_p1", title: "x" });
	router = testRouter();
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
		if (String(url) === "/api/practice/due") return json({ steps });
		if (String(url) === "/api/chats") return answer();
		return json({ error: "no" }, 404);
	}) as typeof fetch;
});
afterEach(async () => {
	await act(async () => root?.unmount());
	root = undefined;
	resetDuePractice();
	document.body.innerHTML = "";
});

/** Check a missing part with `assert.ok(!find(id))`, never `assert.equal(find(id), null)`:
 *  when that fails, node prints the whole DOM and React tree and uses all memory. */
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
const starts = () => calls.filter((c) => c.url === "/api/chats");
async function mount() {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => root!.render(<TestRouter router={router.router}><ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}><InteractionLayersProvider><DuePracticeControl /></InteractionLayersProvider></ServerEventsProvider></TestRouter>));
	await settle();
}
/** The section in a router that shows the new page only after `end`. */
async function mountSlow() {
	let end!: () => void;
	const page = new Promise<void>((resolve) => (end = resolve));
	const pushes: string[] = [];
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => root!.render(<SlowRouter pushes={pushes} page={page}><ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}><InteractionLayersProvider><DuePracticeControl /></InteractionLayersProvider></ServerEventsProvider></SlowRouter>));
	await settle();
	return { pushes, end: async () => { await act(async () => end()); await settle(); } };
}
async function openStep() {
	await act(async () => find("due-step")!.click());
	await settle();
}

it("makes the practice of the clicked step and opens it, and makes nothing before the click", async () => {
	await mount();
	assert.deepEqual(starts(), []);
	await openStep();
	assert.deepEqual(starts().map((c) => c.body), [
		{ title: 'Practice the step "Uneven pull" with me.', kind: "practice", practiceSource: { lessonChatId: "chat_1", stepIds: ["a"] } },
	]);
	assert.deepEqual(router.pushes, ["/chat/chat_p1"]);
});

it("opens the setup and no session without model access (error state)", async () => {
	answer = () => json({ error: "No model configured", code: "models_not_configured", missing: ["strong"] }, 503);
	await mount();
	await openStep();
	assert.deepEqual(router.pushes, []);
	assert.ok(find("setup-close"), "the setup dialog is open");
	assert.ok(!find("due-practice-error"));
});

it("says that the step left the plan and reads the list again (error state)", async () => {
	await mount();
	answer = () => json({ error: "A step is no longer in the lesson plan. Open the plan again." }, 409);
	steps = [];
	await openStep();
	assert.deepEqual(router.pushes, []);
	assert.ok(!find("due-step"), "the old row is gone");
	assert.equal(find("due-practice-error")!.textContent, "A step is no longer in the lesson plan. Open the plan again.");
	assert.equal(calls.filter((c) => c.url === "/api/practice/due").length, 2);
	await act(async () => find("due-practice-error-close")!.click());
	await settle();
	assert.ok(!find("due-practice"), "with no due step and no error, the section goes");
});

it("makes one practice for two fast clicks, for the lesson of the row (two lessons with the same step id)", async () => {
	steps = [row, { ...row, lessonChatId: "chat_2", stepTitle: "Second" }];
	let release!: (res: Response) => void;
	const wait = new Promise<Response>((resolve) => (release = resolve));
	answer = () => wait as unknown as Response;
	await mount();
	const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid="due-step"]')];
	await act(async () => rows()[1]!.click());
	await settle();
	assert.deepEqual(rows().map((r) => r.getAttribute("aria-disabled") === "true"), [true, true]);
	await act(async () => rows()[0]!.click());
	await act(async () => release(json({ id: "chat_p2", title: "x" })));
	await settle();
	assert.deepEqual(starts().map((c) => (c.body as { practiceSource: unknown }).practiceSource), [{ lessonChatId: "chat_2", stepIds: ["a"] }]);
	assert.deepEqual(router.pushes, ["/chat/chat_p2"]);
});

it("says why when the start gets no answer, and the row works again", async () => {
	await mount();
	answer = () => { throw new TypeError("Failed to fetch"); };
	await openStep();
	assert.deepEqual(router.pushes, []);
	assert.ok(find("due-practice-error")!.textContent!.length > 0);
	assert.ok(!find("due-practice-error")!.textContent!.includes("Failed to fetch"), "no raw error text");
	answer = () => json({ id: "chat_p3", title: "x" });
	await openStep();
	assert.deepEqual(router.pushes, ["/chat/chat_p3"]);
	assert.ok(!find("due-practice-error"));
});

it("does not open the practice after the learner left the home screen during a slow start, and deletes it", async () => {
	let release!: (res: Response) => void;
	const wait = new Promise<Response>((resolve) => (release = resolve));
	answer = () => wait as unknown as Response;
	await mount();
	await openStep();
	await act(async () => root!.unmount());
	root = undefined;
	await act(async () => release(json({ id: "chat_late", title: "x" })));
	await settle();
	assert.deepEqual(router.pushes, []);
	assert.deepEqual(calls.filter((c) => c.method === "DELETE").map((c) => c.url), ["/api/chats/chat_late?mode=preserve-graph"]);
});

it("keeps the rows off until the practice page shows: a second click makes no second practice", async () => {
	steps = [row, { ...row, lessonChatId: "chat_2", stepTitle: "Second" }];
	const nav = await mountSlow();
	const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid="due-step"]')];
	await act(async () => rows()[0]!.click());
	await settle();
	assert.deepEqual(nav.pushes, ["/chat/chat_p1"]);
	assert.deepEqual(rows().map((r) => r.getAttribute("aria-disabled") === "true"), [true, true]);
	await act(async () => rows()[1]!.click());
	await settle();
	assert.equal(starts().length, 1);
	// The navigation ended and the section is still here: the rows work again.
	await nav.end();
	assert.deepEqual(rows().map((r) => r.getAttribute("aria-disabled") === "true"), [false, false]);
	await act(async () => rows()[1]!.click());
	await settle();
	assert.equal(starts().length, 2);
});

it("makes one practice for two clicks before the next render", async () => {
	await mount();
	await act(async () => {
		find("due-step")!.click();
		find("due-step")!.click();
	});
	await settle();
	assert.equal(starts().length, 1);
	assert.deepEqual(router.pushes, ["/chat/chat_p1"]);
});

/** A click as a browser sends it: the button has the focus first. Detail 0 is Enter or Space, 1 is the pointer. */
async function clickWithFocus(id: string, detail: 0 | 1) {
	await act(async () => {
		const el = find(id)!;
		el.focus();
		el.blur = () => document.body.focus(); // linkedom has no blur
		const event = new dom.window.Event("click", { bubbles: true });
		Object.assign(event, { detail });
		el.dispatchEvent(event);
	});
	await settle();
}
const focusedId = () => document.activeElement?.getAttribute("data-testid") ?? "nothing";

it("leaves no focus on a row after a pointer click, so that Enter does not start a failed practice again", async () => {
	await mount();
	answer = () => json({ error: "no" }, 500);
	await clickWithFocus("due-step", 1);
	assert.ok(!!find("due-practice-error"));
	assert.equal(focusedId(), "nothing");
});

it("keeps the focus on the row after a start with the keyboard fails", async () => {
	await mount();
	answer = () => json({ error: "no" }, 500);
	await clickWithFocus("due-step", 0);
	assert.ok(!!find("due-practice-error"));
	assert.equal(focusedId(), "due-step");
});

it("moves the focus to the section's title after Close with the keyboard, and not after a pointer click", async () => {
	await mount();
	answer = () => json({ error: "no" }, 500);
	await openStep();
	await clickWithFocus("due-practice-error-close", 0);
	assert.ok(!find("due-practice-error"));
	assert.equal(focusedId(), "due-practice-toggle");
	await openStep();
	await clickWithFocus("due-practice-error-close", 1);
	assert.notEqual(focusedId(), "due-practice-toggle");
});

it("moves the focus to the section's title after Try again with the keyboard", async () => {
	const good = globalThis.fetch;
	globalThis.fetch = (async () => json({ error: "no" }, 500)) as typeof fetch;
	const originalError = console.error;
	console.error = () => {};
	try {
		await mount();
		assert.ok(!!find("due-practice-retry"));
		globalThis.fetch = good;
		await clickWithFocus("due-practice-retry", 0);
	} finally { console.error = originalError; }
	assert.ok(!find("due-practice-retry"));
	assert.equal(focusedId(), "due-practice-toggle");
});
