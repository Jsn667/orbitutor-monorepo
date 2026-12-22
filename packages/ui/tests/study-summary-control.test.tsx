// @ts-nocheck
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { StudySummaryControl } from "../src/components/study-summary.tsx";
import { InteractionLayersProvider } from "../src/components/interaction-layers.tsx";

// Slice L6 on the home screen: the header control reads the summary when it
// mounts, again when the window gets focus, again when the learner opens the
// panel, and again on "Try again" after an error. It sends the time zone of
// this device.

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
const originalFetch = globalThis.fetch;
const originalError = console.error;

const body = (streak: number) => ({
	timeZone: "UTC", timeZoneFallback: false, today: "2026-12-21", streak, studiedToday: true, restDaysLeft: 2, restDaysPerWeek: 2, studyDays: streak,
	calendar: { month: "2026-12", leadingBlanks: 1, days: [{ date: "2026-12-21", count: 1, shade: 1, future: false }] },
	counts: { week: { lessonsStarted: 1, practiceSessions: 0, problemsSolved: 0 }, total: { lessonsStarted: 1, practiceSessions: 0, problemsSolved: 0 } },
});

let root: Root | undefined;
let host: HTMLElement | undefined;
let urls: string[];
/** The next answers: a number is a status with an error body, an object is a good body. */
let answers: (number | object)[];

async function mount() {
	urls = [];
	globalThis.fetch = async (input) => {
		urls.push(String(input));
		const next = answers.length > 1 ? answers.shift()! : answers[0]!;
		return typeof next === "number" ? Response.json({ error: "x" }, { status: next }) : Response.json(next);
	};
	console.error = () => {};
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => root!.render(<InteractionLayersProvider><StudySummaryControl /></InteractionLayersProvider>));
}
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
const pillButton = () => find("study-summary-pill")!.closest("button")!;
async function press(node: HTMLElement) {
	await act(async () => node.dispatchEvent(new dom.window.Event("click", { bubbles: true })));
	await settle();
}

afterEach(async () => {
	await act(async () => root?.unmount());
	host?.remove();
	root = undefined;
	host = undefined;
	globalThis.fetch = originalFetch;
	console.error = originalError;
});

describe("StudySummaryControl", () => {
	it("reads the summary once on mount, with the time zone of this device", async () => {
		answers = [body(3)];
		await mount();
		await settle();
		assert.equal(find("study-summary-pill")?.textContent, "3 study days");
		const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
		assert.deepEqual(urls, [`/api/study/summary?tz=${encodeURIComponent(tz)}`]);
		assert.equal(find("study-summary-panel"), null, "the panel is closed at the start");
	});

	it("reads again when the window gets focus, and stops after unmount", async () => {
		answers = [body(3), body(4)];
		await mount();
		await settle();
		await act(async () => window.dispatchEvent(new dom.window.Event("focus")));
		await settle();
		assert.equal(urls.length, 2);
		assert.equal(find("study-summary-pill")?.textContent, "4 study days");
		await act(async () => root!.unmount());
		root = undefined;
		window.dispatchEvent(new dom.window.Event("focus"));
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(urls.length, 2, "no read after unmount");
	});

	it("reads again when the learner opens the panel, and not when the learner closes it", async () => {
		answers = [body(3), body(5)];
		await mount();
		await settle();
		await press(pillButton());
		assert.equal(urls.length, 2);
		assert.equal(pillButton().getAttribute("aria-expanded"), "true");
		assert.equal(find("study-streak")?.textContent, "5 study days");
		await press(pillButton());
		assert.equal(urls.length, 2);
		assert.equal(find("study-summary-panel"), null);
	});

	it("shows the error with Try again, and Try again reads again", async () => {
		answers = [500, body(2)];
		await mount();
		await settle();
		assert.equal(find("study-summary-pill")?.textContent, "Study days");
		await press(pillButton());
		// Opening the panel reads again; the second answer is good.
		assert.equal(find("study-streak")?.textContent, "2 study days");
		answers = [500, body(6)];
		await act(async () => window.dispatchEvent(new dom.window.Event("focus")));
		await settle();
		assert.equal(find("study-retry")?.textContent, "Try again");
		await press(find("study-retry")!);
		assert.equal(find("study-streak")?.textContent, "6 study days");
		assert.equal(find("study-retry"), null);
	});
});
