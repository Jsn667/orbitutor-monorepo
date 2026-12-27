/**
 * Keyboard access to the due list (slice L3) and the study days (slice L6).
 * The app's Tab rule stops the browser's own Tab walk and cycles a fixed
 * chain of controls. These controls must be in that chain.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { Home } from "../src/components/home.tsx";
import { NewSession } from "../src/components/new-session.tsx";
import { AppShell, SidebarProvider } from "../src/components/sidebar.tsx";
import { resetDuePractice } from "../src/components/due-practice-store.ts";
import { AppFactsProvider } from "../src/providers.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const originalError = console.error;
after(() => { console.error = originalError; });

const dueAt = new Date(Date.now() - 86_400_000).toISOString();
const row = (stepId: string) => ({ lessonChatId: "chat_1", lessonTitle: "Tides", stepId, stepTitle: `Step ${stepId}`, level: "new", dueAt, sessions: 0 });
const summary = {
	timeZone: "UTC", timeZoneFallback: false, today: "2026-12-21", streak: 3, studiedToday: true, restDaysLeft: 2, restDaysPerWeek: 2, studyDays: 3,
	calendar: { month: "2026-12", leadingBlanks: 1, days: [{ date: "2026-12-21", count: 1, shade: 1, future: false }] },
	counts: { week: { lessonsStarted: 1, practiceSessions: 0, problemsSolved: 0 }, total: { lessonsStarted: 1, practiceSessions: 0, problemsSolved: 0 } },
};

let steps: unknown[];
let close: (() => Promise<void>) | undefined;
beforeEach(() => {
	console.error = () => {}; // the other reads of the frame have no answer here
	steps = [row("a"), row("b")];
	resetDuePractice();
});
afterEach(async () => {
	await close?.();
	close = undefined;
	resetDuePractice();
});

async function mount(app: "desktop" | "web") {
	const browser = {
		localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	};
	const saved = Object.keys(browser).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	for (const [key, value] of Object.entries(browser)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const page = app === "desktop"
		? <Home initialConfigured rendering={false} />
		: <NewSession initialConfigured />;
	const f = await mountPluginChrome({ activate() {} }, (
		<AppFactsProvider facts={app === "web" ? { newSessionIsHome: true } : {}}>
			<SidebarProvider><AppShell>{page}</AppShell></SidebarProvider>
		</AppFactsProvider>
	), {
		pathname: app === "desktop" ? "/" : "/chat/new",
		fetch: (async (url: string) => {
			if (String(url) === "/api/practice/due") return Response.json({ steps });
			if (String(url).startsWith("/api/study/summary")) return Response.json(summary);
			throw new Error("no answer");
		}) as typeof fetch,
	});
	close = async () => {
		await f.close();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	await act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
	const document = f.document;
	/** One key on the focused element. */
	const press = async (key: string) => {
		const event = new window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(event, { key });
		await act(async () => { (document.activeElement ?? document.body).dispatchEvent(event); });
		return event;
	};
	/** The focused control, in words. */
	const focused = () => {
		const el = document.activeElement as HTMLElement | null;
		if (!el || el === (document.body as unknown)) return "nothing";
		if (el.hasAttribute("data-file-path-input")) return "message box";
		if (el.getAttribute("data-testid") === "due-step") return el.querySelector('[data-testid="due-step-title"]')?.textContent ?? "";
		return el.getAttribute("data-testid") ?? el.getAttribute("aria-label") ?? el.tagName;
	};
	const walk = async (presses: number) => {
		const seen: string[] = [];
		for (let i = 0; i < presses; i++) { await press("Tab"); seen.push(focused()); }
		return seen;
	};
	return { document, press, focused, walk };
}

for (const app of ["desktop", "web"] as const) {
	describe(`the Tab key on the start screen (${app})`, () => {
		it("goes from the message box to the due list and the study days, and back", async () => {
			const f = await mount(app);
			(f.document.body as unknown as HTMLElement).focus();
			assert.deepEqual(await f.walk(6), ["message box", "due-practice-toggle", "Step a", "Step b", "3 study days", "message box"]);
		});

		it("goes to the study days when nothing is due", async () => {
			steps = [];
			const f = await mount(app);
			(f.document.body as unknown as HTMLElement).focus();
			assert.deepEqual(await f.walk(3), ["message box", "3 study days", "message box"]);
		});

		it("leaves Enter on a due row to the row, and Tab never moves the focus by the browser's own rule", async () => {
			const f = await mount(app);
			(f.document.body as unknown as HTMLElement).focus();
			await f.walk(3);
			assert.equal(f.focused(), "Step a");
			assert.equal((await f.press("Enter")).defaultPrevented, false, "the row's own Enter starts the practice");
			assert.equal((await f.press("Tab")).defaultPrevented, true);
		});

		it("gives each control that it reaches a focus ring", async () => {
			const f = await mount(app);
			(f.document.body as unknown as HTMLElement).focus();
			await f.walk(1);
			for (let i = 0; i < 4; i++) {
				await f.press("Tab");
				const el = f.document.activeElement as unknown as HTMLElement;
				assert.ok(el.className.includes("focus-visible:ring-2"), `${f.focused()} has no focus ring`);
			}
		});
	});
}
