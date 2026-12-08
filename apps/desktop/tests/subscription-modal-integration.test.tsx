import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { HostDialog } from "@orbitutor/ui/components/host-dialog.tsx";
import { InteractionLayersProvider, useInteractionLayers, type InteractionLayersController } from "@orbitutor/ui/components/interaction-layers.tsx";
import { ChatGPTConnection, ChatGPTUIProvider } from "../components/settings/chatgpt-connection.tsx";
import { NativeSubscriptionConnection, NativeSubscriptionUIProvider, emptySubscriptionStatus } from "../components/settings/subscription-connections.tsx";
import type { ChatGPTStatus } from "@orbitutor/core";
import { installModalDom } from "@orbitutor/ui/testing/modal-dom.ts";

let root: Root | undefined, restore: (() => void) | undefined;
const originalFetch = globalThis.fetch;
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
function fixture() {
	const dom = parseHTML("<html><head></head><body><div id='root'></div><button id='launcher'>Launch</button></body></html>");
	const globals = { React, window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restoreModalDom = installModalDom(dom);
	restore = () => {
		restoreModalDom();
		for (const [key, value] of saved) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); }
	};
	root = createRoot(document.querySelector("#root")!);
	let controller!: InteractionLayersController;
	function Probe() { controller = useInteractionLayers(); return null; }
	return {
		dom,
		controller: () => controller,
		async render(children: React.ReactNode) { await act(async () => root!.render(<InteractionLayersProvider><Probe />{children}</InteractionLayersProvider>)); },
		async escape(target: EventTarget = document) {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true }); Object.assign(event, { key: "Escape" });
			await act(async () => { controller.captureKeyDown(event as unknown as KeyboardEvent); target.dispatchEvent(event); });
			return event;
		},
	};
}
const byTest = (id: string) => { const node = document.querySelector<HTMLElement>(`[data-testid='${id}']`); assert(node, `missing ${id}`); return node; };
async function click(node: HTMLElement) { await act(async () => node.click()); }
afterEach(async () => {
	await act(async () => root?.unmount()); root = undefined;
	await new Promise(resolve => setTimeout(resolve, 5));
	restore?.(); restore = undefined; globalThis.fetch = originalFetch;
});


// The desktop's subscription dialogs in the shared modal stack (split from
// @orbitutor/ui's modal-integration test, restructure stream C).
for (const provider of ["chatgpt", "native"] as const) it(`${provider} return-to stops at confirmation-back, pending cancellation, and busy refusal`, async () => {
	const f = fixture(), cancellation = deferred<void>();
	let cancelCalls = 0;
	const listeners = new Set<() => void>();
	let status: ChatGPTStatus = { available: true, pending: false, allowBackgroundUse: true, activeId: "fixture", accounts: [{ id: "fixture", email: "fixture@example.invalid", registration: "fixture", connected: true }], error: null };
	const native = { ...emptySubscriptionStatus("xai"), available: true, connected: true, connectionId: "fixture" };
	window.lh = { expandWindow() {}, chatgpt: {
		status: async () => status, onChange: cb => { listeners.add(cb); return () => { listeners.delete(cb); }; },
		cancel: async () => { cancelCalls++; await cancellation.promise; status = { ...status, pending: false }; return status; },
		login: async () => status, select: async () => status, disconnect: async () => status, consent: async () => status, logout: async () => status,
	}, subscriptions: {
		status: async () => [native], onChange: cb => { listeners.add(cb); return () => { listeners.delete(cb); }; },
		cancel: async () => { cancelCalls++; await cancellation.promise; native.pending = false; },
		login: async () => {}, consent: async () => {}, disconnect: async () => {}, retry: async () => {}, respond: async () => {}, open: async () => {},
	} };
	const button = (text: string) => { const node = [...document.querySelectorAll<HTMLButtonElement>("button")].find(node => node.textContent === text); assert(node, `missing ${text}`); return node; };
	await f.render(<HostDialog open layerId="settings" onClose={() => assert.fail("must not close target")}><h2>Settings</h2>
		{provider === "chatgpt" ? <ChatGPTUIProvider><ChatGPTConnection /></ChatGPTUIProvider> : <NativeSubscriptionUIProvider><NativeSubscriptionConnection providerId="xai" /></NativeSubscriptionUIProvider>}
	</HostDialog>);
	await click(button("Manage…")); await click(button("Disconnect"));
	let result: string | undefined;
	await act(async () => { result = f.controller().popTo("settings"); });
	assert.equal(result, "handled-without-close"); assert.equal(cancelCalls, 0); assert.equal(f.controller().getSnapshot().length, 2);
	status = { ...status, pending: true }; native.pending = true;
	await act(async () => { for (const listener of listeners) listener(); });
	await act(async () => { result = f.controller().popTo("settings"); });
	assert.equal(result, "pending"); assert.equal(cancelCalls, 1); assert.equal(f.controller().getSnapshot().length, 2);
	await act(async () => { result = f.controller().popTo("settings"); });
	assert.equal(result, "blocked"); assert.equal(cancelCalls, 1);
	await act(async () => cancellation.resolve());
	assert.equal(f.controller().getSnapshot().length, 1);
	delete window.lh;
});
