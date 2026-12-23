/**
 * An app with no home screen (the fact `newSessionIsHome`, the web app) shows
 * the due list (slice L3) and the study days (slice L6) on /chat/new, and the
 * sidebar's "Due practice" row leads there. Without the fact (the desktop)
 * /chat/new shows neither part and does not read the study days.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { NewSession } from "../src/components/new-session.tsx";
import { AppShell, SidebarProvider } from "../src/components/sidebar.tsx";
import { resetDuePractice } from "../src/components/due-practice-store.ts";
import { AppFactsProvider, type AppFacts } from "../src/providers.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { TestRouter, testRouter } from "./helpers/test-router.tsx";

const originalError = console.error;
after(() => { console.error = originalError; });

const WEB: AppFacts = { newSessionIsHome: true, sidebarDrawer: true };
const yesterday = new Date(Date.now() - 86_400_000).toISOString();
const row = { lessonChatId: "chat_1", lessonTitle: "Tides", stepId: "a", stepTitle: "Uneven pull", level: "new", dueAt: yesterday, sessions: 0 };
const summary = {
	timeZone: "UTC", timeZoneFallback: false, today: "2026-12-21", streak: 3, studiedToday: true, restDaysLeft: 2, restDaysPerWeek: 2, studyDays: 3,
	calendar: { month: "2026-12", leadingBlanks: 1, days: [{ date: "2026-12-21", count: 1, shade: 1, future: false }] },
	counts: { week: { lessonsStarted: 1, practiceSessions: 0, problemsSolved: 0 }, total: { lessonsStarted: 1, practiceSessions: 0, problemsSolved: 0 } },
};

let steps: unknown[];
/** Answers that replace the defaults, by the start of the URL. */
let answers: Record<string, () => Response>;
let urls: string[];
let closers: (() => Promise<void>)[];
beforeEach(() => {
	console.error = () => {}; // the other reads of the frame have no answer here
	steps = [row];
	answers = {};
	urls = [];
	closers = [];
	resetDuePractice();
});
afterEach(async () => {
	for (const close of closers) await close();
	resetDuePractice();
});

async function mount({ facts = {}, pathname = "/chat/new", mode, page = true, width = 900 }: { facts?: AppFacts; pathname?: string; mode?: "practice"; page?: boolean; width?: number }) {
	const browser = {
		localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
		matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	};
	const saved = Object.keys(browser).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	for (const [key, value] of Object.entries(browser)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const { router, pushes } = testRouter();
	const f = await mountPluginChrome({ activate() {} }, (
		<AppFactsProvider facts={facts}>
			<TestRouter router={router}>
				<SidebarProvider><AppShell>{page ? <NewSession initialConfigured mode={mode} /> : <p>A lesson</p>}</AppShell></SidebarProvider>
			</TestRouter>
		</AppFactsProvider>
	), {
		pathname,
		fetch: (async (url: string) => {
			urls.push(String(url));
			const other = Object.keys(answers).find((start) => String(url).startsWith(start));
			if (other) return answers[other]!();
			if (String(url) === "/api/practice/due") return Response.json({ steps });
			if (String(url).startsWith("/api/study/summary")) return Response.json(summary);
			throw new Error("no answer");
		}) as typeof fetch,
	});
	closers.push(async () => {
		await f.close();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	});
	const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
	await settle();
	if (width !== 900) { await f.resize(width); await settle(); }
	const find = (id: string) => f.document.querySelector(`[data-testid="${id}"]`) as unknown as HTMLElement | null;
	return { find, pushes, document: f.document, click: async (el: HTMLElement) => { await f.click(el); await settle(); } };
}

describe("/chat/new in an app with no home screen", () => {
	for (const mode of [undefined, "practice"] as const) {
		it(`shows the due list and the study days (${mode ?? "teach"} draft)`, async () => {
			const { find } = await mount({ facts: WEB, mode });
			assert.equal(find("due-step-title")?.textContent, "Uneven pull");
			assert.equal(find("study-summary-pill")?.textContent, "3 study days");
		});
	}

	it("lets the learner click the list: a parent of it takes the clicks again", async () => {
		const { find } = await mount({ facts: WEB });
		// The nearest pointer-events class above the list decides.
		const setting = find("due-practice")!.closest(".pointer-events-auto, .pointer-events-none");
		assert.ok(setting!.classList.contains("pointer-events-auto"));
	});

	it("puts the list above the message box", async () => {
		const { document } = await mount({ facts: WEB });
		const order = [...document.querySelectorAll('[data-testid="due-practice"], [data-testid="composer"]')].map((el) => el.getAttribute("data-testid"));
		assert.deepEqual(order, ["due-practice", "composer"]);
	});

	it("shows no list when nothing is due, and keeps the study days", async () => {
		steps = [];
		const { find } = await mount({ facts: WEB });
		assert.ok(!find("due-practice"));
		assert.ok(find("study-summary"));
	});
});

describe("/chat/new in an app with no home screen: the cursor and the error states", () => {
	for (const mode of [undefined, "practice"] as const) {
		it(`keeps the cursor in the message box when the list shows (${mode ?? "teach"} draft)`, async () => {
			const { find, document } = await mount({ facts: WEB, mode });
			assert.ok(find("due-practice"), "the list is on the page");
			const box = find("composer")!.querySelector("textarea, [data-file-path-input]");
			assert.ok(box);
			assert.ok(document.activeElement === (box as unknown));
		});
	}

	it("says why the due list is missing, and Try again reads it", async () => {
		answers["/api/practice/due"] = () => Response.json({}, { status: 500 });
		const { find, click } = await mount({ facts: WEB });
		assert.equal(find("due-practice-read-error")?.textContent, "The due practice could not be read.");
		assert.equal(find("due-practice-retry")?.textContent, "Try again");
		delete answers["/api/practice/due"];
		await click(find("due-practice-retry")!);
		assert.ok(!find("due-practice-read-error"));
		assert.equal(find("due-step-title")?.textContent, "Uneven pull");
	});

	it("says why the study days are missing, and Try again reads them", async () => {
		answers["/api/study/summary"] = () => Response.json({}, { status: 500 });
		const { find, click } = await mount({ facts: WEB });
		await click(find("study-summary-pill")!.closest("button") as HTMLElement);
		assert.ok(find("study-summary-panel")?.textContent?.includes("The study days could not be read."));
		assert.equal(find("study-retry")?.textContent, "Try again");
		delete answers["/api/study/summary"];
		await click(find("study-retry")!);
		assert.equal(find("study-streak")?.textContent, "3 study days");
	});

	it("opens the setup dialog, and no practice, without model access", async () => {
		answers["/api/chats"] = () => Response.json({ code: "models_not_configured" }, { status: 503 });
		const { find, pushes, click } = await mount({ facts: WEB });
		assert.ok(!find("setup-close"));
		await click(find("due-step")!);
		assert.ok(find("setup-close"), "the setup dialog is open");
		assert.ok(!find("due-practice-error"));
		assert.deepEqual(pushes, []);
	});

	it("opens the practice of a step that the learner clicks", async () => {
		answers["/api/chats"] = () => Response.json({ id: "chat_p1" });
		const saved = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
		// The start gives the first message to the chat page through this.
		const kept = new Map<string, string>();
		Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) } });
		try {
			const { find, pushes, click } = await mount({ facts: WEB });
			await click(find("due-step")!);
			assert.deepEqual(pushes, ["/chat/chat_p1"]);
		} finally {
			if (saved) Object.defineProperty(globalThis, "sessionStorage", saved);
			else Reflect.deleteProperty(globalThis, "sessionStorage");
		}
	});
});

describe("/chat/new on the desktop (no fact)", () => {
	for (const mode of [undefined, "practice"] as const) {
		it(`shows neither part and does not read the study days (${mode ?? "teach"} draft)`, async () => {
			const { find } = await mount({ mode });
			assert.ok(find("composer"));
			assert.ok(!find("due-practice"));
			assert.ok(!find("study-summary"));
			assert.equal(urls.filter((url) => url.startsWith("/api/study/summary")).length, 0);
		});
	}
});

describe("the sidebar's Due practice row", () => {
	it("opens /chat/new from a lesson when the app has no home screen", async () => {
		const { find, pushes, click } = await mount({ facts: WEB, pathname: "/chat/chat_1", page: false });
		await click(find("sidebar-due-practice")!);
		assert.deepEqual(pushes, ["/chat/new"]);
	});

	it("opens the home screen on the desktop, also from /chat/new", async () => {
		const { find, pushes, click } = await mount({});
		await click(find("sidebar-due-practice")!);
		assert.deepEqual(pushes, ["/"]);
	});

	it("unfolds the list on /chat/new and stays there, so that the draft is safe", async () => {
		const { find, pushes, click } = await mount({ facts: WEB, mode: "practice" });
		await click(find("due-practice-toggle")!);
		assert.ok(!find("due-step"));
		await click(find("sidebar-due-practice")!);
		assert.ok(find("due-step"));
		assert.deepEqual(pushes, []);
	});

	it("leaves the sidebar open at a wide width, where it covers nothing", async () => {
		const { find, document, click } = await mount({ facts: WEB, pathname: "/chat/chat_1", page: false });
		const hidden = () => document.querySelector("aside")?.getAttribute("aria-hidden");
		assert.equal(hidden(), "false");
		await click(find("sidebar-due-practice")!);
		assert.equal(hidden(), "false");
	});

	it("closes the drawer of a phone width, which covers the list", async () => {
		const { find, document, click } = await mount({ facts: WEB, width: 390 });
		const open = () => Boolean(document.querySelector('[data-testid="sidebar-drawer-backdrop"]'));
		await click([...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Open sidebar") as unknown as HTMLElement);
		assert.ok(open());
		await click(find("sidebar-due-practice")!);
		assert.ok(!open());
	});
});
