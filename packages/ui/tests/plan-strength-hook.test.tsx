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
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (url: string) => {
	calls.push(url);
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
function Harness({ chatId }: { chatId?: string }) {
	const strength = usePlanStrength(chatId);
	seen = strength.views.size;
	return null;
}

let root: Root | undefined;
afterEach(async () => {
	await act(async () => root?.unmount());
	root = undefined;
	calls = [];
	emit = undefined;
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
});

it("does not read without a lesson id", async () => {
	await mount(undefined);
	assert.deepEqual(calls, []);
	assert.equal(seen, 0);
});

after(() => {
	globalThis.fetch = originalFetch;
});
