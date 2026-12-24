import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { Chat } from "../src/components/chat.tsx";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

// A failed turn gives the chat a Retry button. The click sends a request, so
// the fixture decides how that send fails and the test reads the real banner.
async function bannerAfterFailedSend(answer: () => Response): Promise<string> {
	const messages = [
		{ id: "u", role: "user", content: [{ type: "text", text: "Explain limits." }], timestamp: 1 },
		{ id: "a", role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 2, stopReason: "error", errorMessage: "fixture", content: [] },
	] as unknown as LhMessage[];
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		fixture = await mountPluginChrome({ activate() {} }, <Chat chatId="one" title="Synthetic lesson" initialMessages={messages} />, {
			pathname: "/chat/one",
			prepareDom(dom) {
				const saved = [[dom.window, "location"], [dom.window, "localStorage"], [dom.window.HTMLElement.prototype, "getAnimations"]]
					.map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
				Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
				Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } });
				Object.defineProperty(dom.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
				return () => { for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
			},
			fetch: async (input, init) => {
				const url = String(input);
				if (init?.method === "POST" && url === "/api/chat") return answer();
				if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
				if (url === "/api/chats/one") return Response.json({ id: "one", messages });
				if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
				if (url.startsWith("/api/jobs")) return Response.json({ jobs: [], turnInFlight: false });
				return Response.json({});
			},
		});
		const retry = fixture.document.querySelector<HTMLElement>('[data-testid="retry-failed-turn"]');
		assert.ok(!!retry, "the failed turn must offer Retry");
		await fixture.click(retry!);
		await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
		const banner = fixture.document.querySelector('[data-testid="chat-error-text"]');
		assert.equal(banner?.getAttribute("role"), "alert", "a screen reader must announce the text");
		return banner?.textContent ?? "";
	} finally {
		await fixture?.close();
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver); else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
}

test("the banner tells the learner that the server is out of reach", async () => {
	const text = await bannerAfterFailedSend(() => { throw new TypeError("Failed to fetch"); });
	assert.equal(text, "The app could not reach the server. Check your connection, and then try again.");
});

test("the banner does not show the body of the server's refusal", async () => {
	const text = await bannerAfterFailedSend(() => Response.json({ error: "Service unavailable." }, { status: 503 }));
	assert.equal(text, "The server is not available now. Wait a moment, and then try again.");
});
