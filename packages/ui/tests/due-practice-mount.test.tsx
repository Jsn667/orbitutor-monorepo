/**
 * Slice L3 in the real app frame: the home screen has the "Due practice"
 * section and the sidebar has its count.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, it } from "node:test";
import { Home } from "../src/components/home.tsx";
import { AppShell, SidebarProvider } from "../src/components/sidebar.tsx";
import { resetDuePractice } from "../src/components/due-practice-store.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const originalError = console.error;
after(() => {
	console.error = originalError;
	resetDuePractice();
});

it("shows a due step on the home screen and its count in the sidebar", async () => {
	console.error = () => {}; // the other reads of the frame have no answer here
	const row = { lessonChatId: "chat_1", lessonTitle: "Tides", stepId: "a", stepTitle: "Uneven pull", level: "new", dueAt: new Date(Date.now() - 86_400_000).toISOString(), sessions: 0 };
	// linkedom's window reads these from globalThis.
	const browser = {
		localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	};
	const saved = Object.keys(browser).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	for (const [key, value] of Object.entries(browser)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const f = await mountPluginChrome({ activate() {} }, <SidebarProvider><AppShell><Home initialConfigured rendering={false} /></AppShell></SidebarProvider>, {
		pathname: "/",
		fetch: (async (url: string) => {
			if (String(url) === "/api/practice/due") return Response.json({ steps: [row] });
			throw new Error("no answer");
		}) as typeof fetch,
	});
	try {
		await act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
		const text = (selector: string) => f.document.querySelector(selector)?.textContent;
		assert.equal(text('main [data-testid="due-step-title"]'), "Uneven pull");
		assert.equal(text('aside [data-testid="sidebar-due-count"]'), "1");
	} finally {
		await f.close();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});
