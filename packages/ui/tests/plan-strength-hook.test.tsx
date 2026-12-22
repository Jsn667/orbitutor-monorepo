/**
 * Slice L1: usePlanStrength reads the rings when the plan popup opens, and
 * again only when a turn of the same lesson settles.
 */
import React, { act } from "react";
import assert from "node:assert/strict";
import { after, afterEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { ServerEventsProvider, type NotifySource } from "../src/components/server-events.tsx";
import { usePlanStrength } from "../src/components/plan-strength.tsx";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true });

const due = new Date(Date.UTC(2026, 11, 2, 9)).toISOString();
let calls: string[] = [];
let emit: ((name: string, data: string) => void) | undefined;
/** When set, a test answers the reads itself (for example, late). */
let fetchOverride: ((url: string) => Promise<Response>) | undefined;
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (url: string) => {
	calls.push(url);
	if (fetchOverride) return fetchOverride(url);
	return new Response(JSON.stringify({ lessonChatId: "chat_1", steps: [{ stepId: "a", level: "new", completedAt: null, dueAt: due, sessions: 0 }] }), { status: 200 });
}) as typeof fetch;

const source: NotifySource = {
	close() {},
	onOpen() {},
	onEvent(name, cb) {
		const previous = emit;
		emit = (n, data) => {
			if (n === name) cb(data);
			previous?.(n, data);
		};
	},
};

let seen = 0;
let seenSteps: string[] = [];
function Harness({ chatId }: { chatId?: string }) {
	const strength = usePlanStrength(chatId);
	seen = strength.views.size;
	seenSteps = [...strength.views.keys()];
	return null;
}

let root: Root | undefined;
afterEach(async () => {
	await act(async () => root?.unmount());
	root = undefined;
	calls = [];
	emit = undefined;
	fetchOverride = undefined;
});

async function mount(chatId?: string) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => root!.render(<ServerEventsProvider connect={() => source}><Harness chatId={chatId} /></ServerEventsProvider>));
}

it("reads once on open, and again when a turn of this lesson settles", async () => {
	await mount("chat_1");
	assert.deepEqual(calls, ["/api/practice/steps?lesson=chat_1"]);
	assert.equal(seen, 1);
	await act(async () => emit!("turn-settled", JSON.stringify({ chatId: "chat_other" })));
	assert.equal(calls.length, 1, "another lesson's turn does not read");
	await act(async () => emit!("turn-settled", JSON.stringify({ chatId: "chat_1" })));
	assert.equal(calls.length, 2);
	await act(async () => emit!("turn-settled", JSON.stringify({ chatId: "chat_1" })));
	assert.equal(calls.length, 3, "each settled turn reads again");
});

it("follows the new lesson's turns after the lesson changes", async () => {
	await mount("chat_1");
	await act(async () => root!.render(<ServerEventsProvider connect={() => source}><Harness chatId="chat_2" /></ServerEventsProvider>));
	assert.equal(calls.length, 2);
	await act(async () => emit!("turn-settled", JSON.stringify({ chatId: "chat_1" })));
	assert.equal(calls.length, 2, "the old lesson's turn does not read");
	await act(async () => emit!("turn-settled", JSON.stringify({ chatId: "chat_2" })));
	assert.deepEqual(calls.at(-1), "/api/practice/steps?lesson=chat_2");
	assert.equal(calls.length, 3);
});

it("reads once and does not fail without the server event hub", async () => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => root!.render(<Harness chatId="chat_1" />));
	assert.deepEqual(calls, ["/api/practice/steps?lesson=chat_1"]);
	assert.equal(seen, 1);
});

it("ignores a late answer for the previous lesson after the lesson changes", async () => {
	const answers = new Map<string, (res: Response) => void>();
	fetchOverride = (url) => new Promise((resolve) => answers.set(url, resolve));
	const body = (lesson: string, stepId: string) =>
		new Response(JSON.stringify({ lessonChatId: lesson, steps: [{ stepId, level: "new", completedAt: null, dueAt: due, sessions: 0 }] }));
	await mount("chat_1");
	await act(async () => root!.render(<ServerEventsProvider connect={() => source}><Harness chatId="chat_2" /></ServerEventsProvider>));
	assert.deepEqual(calls, ["/api/practice/steps?lesson=chat_1", "/api/practice/steps?lesson=chat_2"]);
	await act(async () => answers.get("/api/practice/steps?lesson=chat_2")!(body("chat_2", "b")));
	assert.deepEqual(seenSteps, ["b"]);
	await act(async () => answers.get("/api/practice/steps?lesson=chat_1")!(body("chat_1", "a")));
	assert.deepEqual(seenSteps, ["b"], "the old lesson's rings must not replace the new lesson's rings");
});

it("shows no rings of the previous lesson while the new lesson's read is open", async () => {
	await mount("chat_1");
	assert.deepEqual(seenSteps, ["a"]);
	fetchOverride = () => new Promise(() => {});
	await act(async () => root!.render(<ServerEventsProvider connect={() => source}><Harness chatId="chat_2" /></ServerEventsProvider>));
	assert.deepEqual(seenSteps, [], "the old lesson's rings must not show on the new lesson");
});

it("does not read without a lesson id", async () => {
	await mount(undefined);
	assert.deepEqual(calls, []);
	assert.equal(seen, 0);
});

after(() => {
	globalThis.fetch = originalFetch;
});
