/** The page of a lesson that another device sent: it starts no turn when it opens (ADR 0005, S4). */
import assert from "node:assert/strict";
import React, { act } from "react";
import { it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { DEFAULT_THEME } from "@orbitutor/core/themes";

const messages = [
	{ id: "a", role: "user", content: "Hello", timestamp: 1 },
	{ id: "b", role: "assistant", stopReason: "toolUse", timestamp: 2, content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "x" } }] },
	{ id: "r", role: "toolResult", toolCallId: "c1", toolName: "read", content: [{ type: "text", text: "t" }], isError: false, timestamp: 3 },
] as unknown as LhMessage[];

/** The inputs that the page sends when it opens. */
async function sentBy(waitsForLearner: boolean): Promise<string[]> {
	const { window } = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	const sent: string[] = [];
	// The page asks the browser for these. This document has none of them.
	Object.assign(window.HTMLElement.prototype, { getAnimations: () => [], animate: () => ({ cancel() {}, finished: Promise.resolve() }), scrollTo() {}, scrollIntoView() {}, getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }) });
	class Observer { observe() {} unobserve() {} disconnect() {} }
	class Source { addEventListener() {} removeEventListener() {} close() {} }
	const globals = {
		React, window, self: window, document: window.document, HTMLElement: window.HTMLElement, Element: window.Element, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, SVGElement: window.SVGElement,
		getComputedStyle: () => ({ getPropertyValue: () => "" }), ResizeObserver: Observer, IntersectionObserver: Observer, MutationObserver: Observer, EventSource: Source,
		requestAnimationFrame: () => 0, cancelAnimationFrame: () => undefined, IS_REACT_ACT_ENVIRONMENT: true,
		localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
		fetch: (async (_url: unknown, init?: RequestInit) => {
			if (typeof init?.body !== "string") return new Promise(() => undefined);
			sent.push((JSON.parse(init.body) as { input?: { type: string } }).input?.type ?? "other");
			return new Response("no", { status: 503 });
		}) as typeof fetch,
	};
	const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
	Object.assign(window, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), ResizeObserver: Observer, getComputedStyle: globals.getComputedStyle, localStorage: globals.localStorage, location: { search: "", pathname: "/chat/x", href: "http://localhost/chat/x" } });
	try {
		const { ChatPage } = await import("../src/pages/chat.tsx");
		const { ActivityProvider } = await import("../src/components/activity-dock.tsx");
		const { InteractionLayersProvider } = await import("../src/components/interaction-layers.tsx");
		const { PluginsProvider } = await import("../src/components/plugins.tsx");
		const { ServerEventsProvider } = await import("../src/components/server-events.tsx");
		const { AppearanceProvider } = await import("../src/components/settings/appearance.tsx");
		const { SettingsDialogProvider } = await import("../src/components/settings/settings-dialog.tsx");
		const { SidebarProvider } = await import("../src/components/sidebar.tsx");
		const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
		const view = { chat: { id: "x", title: "Lesson", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", messages }, record: null, failure: undefined, waitsForLearner, inFlight: false, compacting: false };
		const root = createRoot(window.document.querySelector("#root")!);
		await act(async () => root.render(
			<AppRouterContext.Provider value={router}><PathnameContext.Provider value="/chat/x"><ServerEventsProvider><PluginsProvider>
				<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}><SidebarProvider><ActivityProvider><InteractionLayersProvider><SettingsDialogProvider>
					<ChatPage view={view} prompt={undefined} />
				</SettingsDialogProvider></InteractionLayersProvider></ActivityProvider></SidebarProvider></AppearanceProvider>
			</PluginsProvider></ServerEventsProvider></PathnameContext.Provider></AppRouterContext.Provider>,
		));
		await act(async () => root.unmount());
		return sent;
	} finally {
		for (const [key, descriptor] of previous) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
}

it("the page continues an interrupted turn of the learner, and never a version of another device", async () => {
	assert.deepEqual(await sentBy(false), ["continue"]);
	assert.deepEqual(await sentBy(true), []);
});
