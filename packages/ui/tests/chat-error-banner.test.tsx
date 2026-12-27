import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { Chat } from "../src/components/chat.tsx";
import { AppFactsProvider, type AppFacts } from "../src/providers.tsx";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

type Fixture = Awaited<ReturnType<typeof mountPluginChrome>>;

const failedTurn = [
	{ id: "u", role: "user", content: [{ type: "text", text: "Explain limits." }], timestamp: 1 },
	{ id: "a", role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 2, stopReason: "error", errorMessage: "fixture", content: [] },
] as unknown as LhMessage[];

/** A real chat with a failed turn. The fixture decides how each send is answered. */
async function withChat(answer: () => Response, facts: AppFacts, run: (fixture: Fixture, posts: () => number) => Promise<void>, messages = failedTurn) {
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	let fixture: Fixture | undefined;
	let posts = 0, signedOutNow = false;
	try {
		fixture = await mountPluginChrome({ activate() {} }, <AppFactsProvider facts={facts}><Chat chatId="one" title="Synthetic lesson" initialMessages={messages} /></AppFactsProvider>, {
			pathname: "/chat/one",
			prepareDom(dom) {
				const saved = [[dom.window, "location"], [dom.window, "localStorage"], [dom.window.HTMLElement.prototype, "getAnimations"], [dom.window.HTMLElement.prototype, "animate"]]
					.map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
				Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
				Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } });
				Object.defineProperty(dom.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(dom.window.HTMLElement.prototype, "animate", { configurable: true, value: () => ({ cancel() {}, finished: Promise.resolve() }) });
				return () => { for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
			},
			fetch: async (input, init) => {
				const url = String(input);
				if (init?.method === "POST" && url === "/api/chat") {
					posts++;
					const response = answer();
					signedOutNow = response.status === 401;
					return response;
				}
				// A provider with a key: without one, a send opens the setup dialog and posts nothing.
				if (url === "/api/models") return Response.json({ providers: [{ id: "fixture", name: "Fixture", keyPresent: true }], models: [], slots: {} });
				// A signed-out learner cannot read the session either.
				if (url === "/api/chats/one") return signedOutNow ? Response.json({ error: "Sign-in required." }, { status: 401 }) : Response.json({ id: "one", messages });
				if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
				if (url.startsWith("/api/jobs")) return Response.json({ jobs: [], turnInFlight: false });
				return Response.json({});
			},
		});
		await run(fixture, () => posts);
	} finally {
		await fixture?.close();
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver); else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
}

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });

function banner(fixture: Fixture): string {
	const found = fixture.document.querySelector('[data-testid="chat-error-text"]');
	assert.equal(found?.getAttribute("role"), "alert", "a screen reader must announce the text");
	return found?.textContent ?? "";
}

async function retry(fixture: Fixture) {
	const button = fixture.document.querySelector<HTMLElement>('[data-testid="retry-failed-turn"]');
	assert.ok(!!button, "the failed turn must offer Retry");
	await fixture.click(button!);
	await settle();
}

async function bannerAfterFailedSend(answer: () => Response, facts: AppFacts = {}): Promise<string> {
	let text = "";
	await withChat(answer, facts, async (fixture) => { await retry(fixture); text = banner(fixture); });
	return text;
}

const signedOut = () => Response.json({ error: "Sign-in required." }, { status: 401 });
const signInLink = (fixture: Fixture) => fixture.document.querySelector('[data-testid="chat-sign-in"]');

test("the banner tells the learner that the server is out of reach", async () => {
	const text = await bannerAfterFailedSend(() => { throw new TypeError("Failed to fetch"); });
	assert.equal(text, "The app could not reach the server. Check your connection, and then try again.");
});

test("the banner does not show the body of the server's refusal", async () => {
	const text = await bannerAfterFailedSend(() => Response.json({ error: "Service unavailable." }, { status: 503 }));
	assert.equal(text, "The server is not available now. Wait a moment, and then try again.");
});

test("the banner of a busy server does not say that the app retries", async () => {
	const text = await bannerAfterFailedSend(() => Response.json({ error: "OrbiTutor is busy. Retrying…" }, { status: 503 }));
	assert.equal(text, "OrbiTutor is busy. Wait a moment, and then try again.");
});

test("an app with a sign-in page offers it in a new tab, and the typed message stays and can go out again", async () => {
	await withChat(signedOut, { signInPath: "/sign-in" }, async (fixture, posts) => {
		const editor = () => fixture.document.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]')!;
		const send = async () => {
			await act(async () => {
				const event = new window.Event("keydown", { bubbles: true, cancelable: true });
				Object.assign(event, { key: "Enter" });
				editor().dispatchEvent(event);
			});
			await settle();
		};
		await act(async () => { editor().textContent = "What is a limit?"; editor().dispatchEvent(new window.Event("input", { bubbles: true })); });
		await send();
		assert.equal(banner(fixture), "You are signed out. Sign in, and then try again. Your text stays on this page.");
		const link = signInLink(fixture);
		assert.equal(link?.getAttribute("href"), "/sign-in");
		assert.equal(link?.getAttribute("target"), "_blank", "this tab keeps the typed text");
		assert.equal(link?.textContent, "Sign in (new tab)");
		assert.equal(editor().textContent, "What is a limit?");
		assert.equal(posts(), 1);
		await send();
		assert.equal(posts(), 2, "the chat can send the same message after the sign-in");
	});
});

test("an app with no sign-in page shows no sign-in link", async () => {
	await withChat(signedOut, {}, async (fixture) => {
		await retry(fixture);
		assert.ok(!signInLink(fixture));
	});
});

test("another error has no sign-in link", async () => {
	await withChat(() => Response.json({ error: "Service unavailable." }, { status: 503 }), { signInPath: "/sign-in" }, async (fixture) => {
		await retry(fixture);
		assert.ok(!signInLink(fixture));
	});
});

test("the Tab key goes from the message box to the banner's sign-in link and Retry, and back", async () => {
	await withChat(signedOut, { signInPath: "/sign-in" }, async (fixture) => {
		await retry(fixture);
		const seen: string[] = [];
		(fixture.document.body as unknown as HTMLElement).focus();
		for (let i = 0; i < 4; i++) {
			// The app's Tab key sends this event (keyboard-shortcuts.tsx).
			await act(async () => { window.dispatchEvent(new CustomEvent("lh:kbd-cycle-fields")); });
			const el = fixture.document.activeElement as HTMLElement | null;
			seen.push(el?.hasAttribute("data-file-path-input") ? "message box" : el?.getAttribute("data-testid") ?? "nothing");
			if (i === 1 || i === 2) assert.ok(/focus-visible:ring-/.test(el?.className ?? ""), `${seen[i]} has no focus ring`);
		}
		assert.deepEqual(seen, ["message box", "chat-sign-in", "retry-failed-turn", "message box"]);
	});
});

test("Enter on the sign-in link opens the link after Tab, and belongs to the message after a pointer click", async () => {
	await withChat(signedOut, { signInPath: "/sign-in" }, async (fixture, posts) => {
		const editor = fixture.document.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]')!;
		await act(async () => { editor.textContent = "What is a limit?"; editor.dispatchEvent(new window.Event("input", { bubbles: true })); });
		await retry(fixture);
		assert.equal(posts(), 1);
		const enter = async (focusVisible: boolean) => {
			const link = signInLink(fixture) as unknown as HTMLElement;
			const matches = link.matches.bind(link);
			link.matches = (selector: string) => selector === ":focus-visible" ? focusVisible : matches(selector);
			const event = new window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key: "Enter" });
			await act(async () => { link.dispatchEvent(event); });
			await settle();
			return event.defaultPrevented;
		};
		assert.equal(await enter(true), false, "the browser opens the link");
		assert.equal(posts(), 1);
		assert.equal(await enter(false), true);
	});
});

test("Enter on a link does not open a folded question; Enter with no focus does", async () => {
	const messages = [
		{ id: "u", role: "user", content: [{ type: "text", text: "Teach me limits." }], timestamp: 1 },
		{ id: "p", role: "assistant", content: [{ type: "toolCall", id: "p1", name: "probe_done", arguments: { assessment: { strands: [], summary: "New." } } }], stopReason: "toolUse", timestamp: 2 },
		{ id: "pr", role: "toolResult", toolCallId: "p1", toolName: "probe_done", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 3 },
		{ id: "q", role: "assistant", content: [{ type: "toolCall", id: "q1", name: "quiz", arguments: {
			nodeId: "a", question: "Is it finite?", options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes", explanation: "Yes.",
		} }], stopReason: "toolUse", timestamp: 4 },
	] as unknown as LhMessage[];
	await withChat(signedOut, { signInPath: "/sign-in" }, async (fixture) => {
		const enter = async (target: Element) => {
			const event = new window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key: "Enter" });
			await act(async () => { target.dispatchEvent(event); });
			await settle();
			return event.defaultPrevented;
		};
		// The transcript has links too, for example in the teacher's text.
		const link = fixture.document.createElement("a");
		link.setAttribute("href", "/sign-in");
		link.matches = (selector: string) => selector === ":focus-visible";
		fixture.document.body.append(link);
		assert.equal(await enter(link as unknown as Element), false, "the browser opens the link");
		assert.equal(await enter(fixture.document.body as unknown as Element), true, "the folded question opens");
	}, messages);
});
