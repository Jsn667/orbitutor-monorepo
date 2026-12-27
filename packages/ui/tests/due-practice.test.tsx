// @ts-nocheck
/**
 * Slice L3 on the home screen and in the sidebar: the due steps come from
 * one shared read of GET /api/practice/due, and leave after a practice.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { DuePracticeSection, DuePracticeSidebarEntry } from "../src/components/due-practice.tsx";
import { DUE_EVENT_DELAY_MS, resetDuePractice, refreshDuePractice, useDuePractice } from "../src/components/due-practice-store.ts";
import { ServerEventsProvider } from "../src/components/server-events.tsx";
import { TestRouter, testRouter } from "./helpers/test-router.tsx";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true });
const originalFetch = globalThis.fetch;
const originalNow = Date.now;
const originalError = console.error;

const NOW = new Date(2026, 11, 10, 12).getTime();
const DAY = 24 * 60 * 60 * 1000;
const step = (stepId: string, days: number, over = {}) => ({
	lessonChatId: "chat_1", lessonTitle: "Fourier", stepId, stepTitle: `Step ${stepId}`, level: "weak", dueAt: new Date(NOW + days * DAY).toISOString(), sessions: 1, ...over,
});

let clock = NOW;
let urls: string[] = [];
/** The next answers (the last one repeats): steps, a status, or "offline". */
let answers: unknown[] = [];
let handlers: Map<string, (data: string) => void>;
let onOpen: () => void;
const connect = () => ({
	close() {},
	onOpen(cb) { onOpen = cb; },
	onEvent(name, cb) { handlers.set(name, cb); },
});

let root: Root | undefined;
let host: HTMLElement | undefined;
const practiced: unknown[] = [];
const pushed: string[] = [];

function Home() {
	const due = useDuePractice();
	return <DuePracticeSection due={due} busy={false} error={null} onPractice={(s) => practiced.push(s.stepId)} onRetry={refreshDuePractice} onCloseError={() => {}} />;
}
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
async function mount(node = <><Home /><DuePracticeSidebarEntry /></>) {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	Date.now = () => clock;
	console.error = () => {};
	globalThis.fetch = async (input) => {
		urls.push(String(input));
		const next = answers.length > 1 ? answers.shift() : answers[0];
		if (next === "offline") throw new TypeError("Failed to fetch");
		return typeof next === "number" ? Response.json({ error: "x" }, { status: next }) : Response.json(Array.isArray(next) ? { steps: next } : next);
	};
	await act(async () => root!.render(<TestRouter router={{ ...testRouter().router, push: (p) => void pushed.push(p) }}><ServerEventsProvider connect={connect}>{node}</ServerEventsProvider></TestRouter>));
	await settle();
}
/** Check a missing part with `assert.ok(!find(id))`, never `assert.equal(find(id), null)`:
 *  when that fails, node prints the whole DOM and React tree and uses all memory. */
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const texts = (id: string) => [...document.querySelectorAll(`[data-testid="${id}"]`)].map((n) => n.textContent);
async function press(node: HTMLElement) {
	await act(async () => node.dispatchEvent(new dom.window.Event("click", { bubbles: true })));
	await settle();
}
const event = async (name: string) => {
	await act(async () => handlers.get(name)!(JSON.stringify({ chatId: "chat_9" })));
	await eventRead();
};
/** Wait until the read after an event is done. */
const eventRead = async () => {
	await act(async () => new Promise((resolve) => setTimeout(resolve, DUE_EVENT_DELAY_MS + 50)));
	await settle();
};

afterEach(async () => {
	await act(async () => root?.unmount());
	host?.remove();
	root = undefined;
	resetDuePractice();
	clock = NOW;
	urls = [];
	practiced.length = 0;
	pushed.length = 0;
	handlers = new Map();
	globalThis.fetch = originalFetch;
	Date.now = originalNow;
	console.error = originalError;
});
handlers = new Map();

describe("due practice", () => {
	it("lists the steps that are due today, in the server's order, and counts them in the sidebar (one read)", async () => {
		answers = [[step("a", -2), step("b", 0), step("c", 1)]];
		await mount();
		assert.deepEqual(urls, ["/api/practice/due"]);
		assert.deepEqual(texts("due-step-title"), ["Step a", "Step b"]);
		assert.deepEqual(texts("due-step-text"), ["Weak · Overdue by 2 days", "Weak · Due today"]);
		assert.deepEqual(texts("due-step-lesson"), ["Fourier", "Fourier"]);
		assert.equal(find("due-practice-count")!.textContent, "2");
		assert.equal(find("sidebar-due-count")!.textContent, "2");
	});

	it("opens the practice of the step that the learner clicks, and nothing before the click", async () => {
		answers = [[step("a", -2), step("b", 0)]];
		await mount();
		assert.deepEqual(practiced, []);
		await press(document.querySelectorAll<HTMLElement>('[data-testid="due-step"]')[1]!);
		assert.deepEqual(practiced, ["b"]);
	});

	it("shows nothing when no step is due today", async () => {
		answers = [[step("c", 1)]];
		await mount();
		assert.ok(!find("due-practice"));
		assert.ok(!find("sidebar-due-practice"));
	});

	it("reads again when a turn settles: a practiced step leaves both parts", async () => {
		answers = [[step("a", -2)], []];
		await mount();
		assert.ok(find("due-practice"));
		await event("turn-settled");
		assert.equal(urls.length, 2, "one read for both parts");
		assert.ok(!find("due-practice"));
		assert.ok(!find("sidebar-due-practice"));
	});

	it("reads again when the session list changes (error state: a deleted lesson)", async () => {
		answers = [[step("a", -2), step("x", -1, { lessonChatId: "chat_2" })], [step("a", -2)]];
		await mount();
		await event("chats-changed");
		assert.deepEqual(texts("due-step-title"), ["Step a"]);
	});

	it("reads again on focus, at most once a minute", async () => {
		answers = [[step("a", -2)]];
		await mount();
		clock += 59_999;
		await act(async () => window.dispatchEvent(new dom.window.Event("focus")));
		await settle();
		assert.equal(urls.length, 1);
		clock += 1;
		await act(async () => window.dispatchEvent(new dom.window.Event("focus")));
		await settle();
		assert.equal(urls.length, 2);
	});

	it("says that the list could not be read, and Try again reads it (error state: read failure)", async () => {
		for (const bad of [500, "offline", { steps: "x" }]) {
			answers = [bad, [step("a", -2)]];
			await mount();
			assert.equal(find("due-practice-read-error")!.textContent, "The due practice could not be read.");
			assert.ok(!find("sidebar-due-practice"));
			await press(find("due-practice-retry")!);
			assert.ok(!find("due-practice-read-error"));
			assert.deepEqual(texts("due-step-title"), ["Step a"]);
			await act(async () => root!.unmount());
			host!.remove();
			resetDuePractice();
		}
	});

	it("keeps the last list after a failed read, with the error", async () => {
		answers = [[step("a", -2)], 500];
		await mount();
		await event("turn-settled");
		assert.deepEqual(texts("due-step-title"), ["Step a"]);
		assert.ok(find("due-practice-read-error"));
	});

	it("shows only the answer to the latest read", async () => {
		const release = [];
		answers = [[]];
		await mount();
		globalThis.fetch = () => new Promise((resolve) => release.push(resolve));
		await act(async () => onOpen());
		await settle();
		await act(async () => onOpen());
		await settle();
		release[1](Response.json({ steps: [step("new", -1)] }));
		await settle();
		release[0](Response.json({ steps: [step("old", -1)] }));
		await settle();
		assert.deepEqual(texts("due-step-title"), ["Step new"]);
	});

	it("reads again when the event channel connects again", async () => {
		answers = [[step("a", -2)], [step("b", 0)]];
		await mount();
		await act(async () => onOpen());
		await settle();
		assert.deepEqual(texts("due-step-title"), ["Step b"]);
	});

	it("moves to the new day after midnight, also when the read fails: tomorrow's step is due", async () => {
		answers = [[step("a", -1), step("c", 1)], "offline"];
		await mount();
		assert.deepEqual(texts("due-step-text"), ["Weak · Overdue by 1 day"]);
		clock = NOW + DAY;
		await act(async () => window.dispatchEvent(new dom.window.Event("focus")));
		await settle();
		assert.deepEqual(texts("due-step-text"), ["Weak · Overdue by 2 days", "Weak · Due today"]);
		assert.equal(find("sidebar-due-count")!.textContent, "2");
	});

	it("reads the new day's list at midnight, with no focus and no event (one read for both parts)", async () => {
		const midnight = new Date(2026, 11, 11).getTime();
		clock = midnight - 60;
		answers = [[step("a", -2)], [step("a", -2), step("b", 1)]];
		await mount();
		assert.equal(urls.length, 1);
		clock = midnight + 1_000;
		await act(async () => new Promise((resolve) => setTimeout(resolve, 150)));
		await settle();
		assert.equal(urls.length, 2);
		assert.deepEqual(texts("due-step-title"), ["Step a", "Step b"]);
	});

	it("reads the new day's list also when the midnight timer fires early (the clock was corrected)", async () => {
		const midnight = new Date(2026, 11, 11).getTime();
		clock = midnight - 60;
		answers = [[step("a", -2)], [step("a", -2), step("b", 1)]];
		await mount();
		clock = midnight - 20;
		await act(async () => new Promise((resolve) => setTimeout(resolve, 65)));
		clock = midnight + 1;
		await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
		await settle();
		assert.deepEqual(texts("due-step-title"), ["Step a", "Step b"]);
		assert.equal(urls.length, 2);
	});

	it("makes one read for many events in a short time (a deleted folder)", async () => {
		answers = [[step("a", -2)], []];
		await mount();
		for (let i = 0; i < 6; i++) {
			await act(async () => handlers.get("chats-changed")!("{}"));
			await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
		}
		await eventRead();
		assert.equal(urls.length, 2);
		assert.ok(!find("due-practice"));
	});

	it("keeps the ring in a narrow row, and names the lesson in the tooltip", async () => {
		await mount(<DuePracticeSection due={{ steps: [step("a", -2)], failed: false, open: true, now: NOW }} busy={false} error={null} onPractice={() => {}} onRetry={() => {}} onCloseError={() => {}} />);
		assert.ok(find("ring-icon")!.classList.contains("shrink-0"), "the ring keeps its size");
		assert.equal(find("due-step")!.getAttribute("title"), `Practice this step: ${step("a", -2).stepTitle} (${step("a", -2).lessonTitle})`);
	});

	it("keeps the sidebar count current after the home section is gone (a lesson is open)", async () => {
		answers = [[step("a", -2)], [step("a", -2), step("b", 0)], [step("b", 0), step("d", 0), step("e", 0)]];
		const parts = (home: boolean) => (
			<TestRouter router={testRouter().router}><ServerEventsProvider connect={connect}>{home ? <Home /> : null}<DuePracticeSidebarEntry /></ServerEventsProvider></TestRouter>
		);
		await mount();
		await act(async () => root!.unmount());
		root = createRoot(host!);
		await act(async () => root!.render(parts(true)));
		await settle();
		await act(async () => root!.render(parts(false)));
		await settle();
		assert.equal(find("sidebar-due-count")!.textContent, "2");
		await event("turn-settled");
		assert.equal(find("sidebar-due-count")!.textContent, "3", "an event still reads the list");
	});

	it("makes no read for an event when both parts are gone", async () => {
		answers = [[step("a", -2)]];
		await mount();
		await act(async () => handlers.get("chats-changed")!("{}"));
		await act(async () => root!.unmount());
		root = undefined;
		await eventRead();
		assert.equal(urls.length, 1);
	});

	it("folds the list and keeps the count", async () => {
		answers = [[step("a", -2)]];
		await mount();
		await press(find("due-practice-toggle")!);
		assert.equal(find("due-practice-toggle")!.getAttribute("aria-expanded"), "false");
		assert.ok(!find("due-step"));
		assert.equal(find("due-practice-count")!.textContent, "1");
	});

	it("opens the home screen from the sidebar, with the list unfolded", async () => {
		answers = [[step("a", -2)]];
		await mount();
		await press(find("due-practice-toggle")!);
		await press(find("sidebar-due-practice")!);
		assert.deepEqual(pushed, ["/"]);
		assert.ok(find("due-step"));
	});

	// A browser takes the focus away from a button that gets "disabled": the
	// learner who pressed Enter on a row would lose the place in the list.
	it("stops the rows while a practice starts and leaves them the focus, and shows why a start failed", async () => {
		answers = [[]];
		const started: string[] = [];
		await mount(<DuePracticeSection due={{ steps: [step("a", -2)], failed: false, open: true, now: NOW }} busy error="A step is no longer in the lesson plan. Open the plan again." onPractice={(s) => started.push(s.stepId)} onRetry={() => {}} onCloseError={() => {}} />);
		const busyRow = find("due-step")!;
		assert.equal(busyRow.getAttribute("aria-disabled"), "true");
		assert.equal(busyRow.hasAttribute("disabled"), false);
		await press(busyRow);
		assert.deepEqual(started, []);
		assert.match(find("due-practice-error")!.textContent!, /no longer in the lesson plan/);
	});
});
