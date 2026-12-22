/**
 * Slice L5: the welcome back card of the desktop and the web app
 * (src/components/welcome-back-card.tsx, docs/practice/PLAN.md 4.8).
 */
import { act } from "react";
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { PlanTree } from "@orbitutor/core/contracts";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { projectView } from "@orbitutor/core/view";
import { InteractionLayersProvider } from "../src/components/interaction-layers.tsx";
import type { StickToBottomContext } from "use-stick-to-bottom";
import { WelcomeBackCard } from "../src/components/welcome-back-card.tsx";
import { TestRouter, testRouter } from "./helpers/test-router.tsx";
import { installModalDom } from "./helpers/modal-dom.ts";

const dom = parseHTML("<html><body></body></html>");
const memory = () => {
	const map = new Map<string, string>();
	return { map, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
};
const local = memory();
let storageFails = false;
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
	sessionStorage: memory(),
	localStorage: {
		getItem: (k: string) => { if (storageFails) throw new Error("denied"); return local.getItem(k); },
		setItem: (k: string, v: string) => { if (storageFails) throw new Error("quota"); local.setItem(k, v); },
	},
});
const restoreModalDom = installModalDom(dom);
after(async () => {
	// The setup dialog's focus scope sends its unmount event in a timer.
	await new Promise((resolve) => setTimeout(resolve, 20));
	restoreModalDom();
});

/** The live size observers, with the element that each one watches. */
const resizes: { element: Element; call: () => void }[] = [];
globalThis.ResizeObserver = class {
	#call: () => void;
	constructor(call: () => void) { this.#call = call; }
	observe(element: Element) { resizes.push({ element, call: this.#call }); }
	unobserve() {}
	disconnect() { for (let i = resizes.length - 1; i >= 0; i--) if (resizes[i]!.call === this.#call) resizes.splice(i, 1); }
} as unknown as typeof ResizeObserver;

const DAY = 86_400_000;
const tree: PlanTree = {
	version: 1,
	nodes: [{ id: "a", title: "Uneven pull", summary: "Near side." }, { id: "b", title: "Two bulges", summary: "One on each side." }, { id: "c", title: "Spring tides" }],
	edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }],
};
const teach = (id: string, at: number, step: string): LhMessage =>
	({ id, role: "assistant", stopReason: "toolUse", timestamp: at, content: [{ type: "text", text: `About ${step}` }, { type: "toolCall", id: `c-${id}`, name: "quiz", arguments: { nodeId: step } }] }) as unknown as LhMessage;
const lesson = (daysAgo: number): LhMessage[] => {
	const at = Date.now() - daysAgo * DAY;
	return [teach("m1", at - 3000, "a"), teach("m2", at - 2000, "b"), teach("m3", at - 1000, "b"), { id: "m4", role: "user", content: "ok", timestamp: at } as unknown as LhMessage];
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("WelcomeBackCard", () => {
	let posts: unknown[] = [];
	let deletes: string[] = [];
	let answer: () => Response | Promise<Response> = () => json({ id: "chat_w", title: "x" });
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		if (init?.method === "DELETE") { deletes.push(String(url)); return json({ ok: true }); }
		if (String(url) !== "/api/chats") return json({ error: "no" }, 404);
		posts.push(JSON.parse(String(init!.body)));
		return answer();
	}) as typeof fetch;
	after(() => { globalThis.fetch = originalFetch; });

	let root: Root | undefined;
	let router = testRouter();
	beforeEach(() => {
		posts = [];
		deletes = [];
		local.map.clear();
		storageFails = false;
		scrolls = 0;
		atEnd = true;
		ends = [];
		resizes.length = 0;
		transcript.remove();
		transcript = document.createElement("div");
		transcript.innerHTML = '<p id="message-m2">b</p><p id="message-m3">b again</p>';
		for (const el of [transcript, ...transcript.children]) (el as HTMLElement).getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
		transcript.scrollTo = () => {};
		document.body.appendChild(transcript);
		router = testRouter();
		answer = () => json({ id: "chat_w", title: "x" });
	});
	const unmount = async () => { await act(async () => root?.unmount()); root = undefined; };
	afterEach(unmount);

	type Props = { chatId?: string; lesson?: boolean; tree?: PlanTree | null; messages?: LhMessage[] };
	/** A transcript with an anchor for m2 and m3, and its scroll calls. */
	let transcript = document.createElement("div");
	let scrolls = 0;
	let atEnd = true;
	let ends: string[] = [];
	const element = ({ messages = lesson(3), ...props }: Props) => (
		<TestRouter router={router.router}><InteractionLayersProvider>
			<WelcomeBackCard
				chatId="chat_1" lesson tree={tree} nativeMessages={messages} messages={projectView(messages)}
				transcript={transcript} scrollRef={{ current: { scrollRef: { current: transcript }, stopScroll: () => { scrolls++; }, state: { get isAtBottom() { return atEnd; } }, scrollToBottom: (how: string) => { ends.push(how); } } as unknown as StickToBottomContext }}
				{...props}
			/>
		</InteractionLayersProvider></TestRouter>
	);
	async function mount(props: Props = {}) {
		const host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		await act(async () => root!.render(element(props)));
		return host;
	}
	const find = (host: Element, id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
	const click = async (host: Element, id: string) => {
		const el = find(host, id);
		assert.ok(el, `${id} is there`);
		await act(async () => el.click());
	};

	it("shows the last step, its summary, the next step and both links after 3 days", async () => {
		const host = await mount();
		assert.match(find(host, "welcome-back-days")!.textContent!, /3 days ago/);
		assert.match(find(host, "welcome-back-current")!.textContent!, /Two bulges.*One on each side\./);
		assert.match(find(host, "welcome-back-next")!.textContent!, /Spring tides/);
		assert.deepEqual(posts, [], "the card makes no call");
	});

	it("goes to the start of the current step and to the last message", async () => {
		const host = await mount();
		const lit = () => [...transcript.querySelectorAll(".lh-source-highlight")].map((el) => el.id);
		await click(host, "welcome-back-step-link");
		assert.deepEqual(lit(), ["message-m2"]);
		await click(host, "welcome-back-last-link");
		assert.ok(lit().includes("message-m3"));
		assert.equal(scrolls, 2);
		assert.ok(!find(host, "welcome-back-notice"));
	});

	it("keeps the end of the transcript in view when the card takes space, not after the reader scrolled up", async () => {
		const host = await mount();
		assert.equal(resizes.length, 1);
		assert.ok(resizes[0]!.element === find(host, "welcome-back"));
		await act(async () => resizes[0]!.call());
		assert.deepEqual(ends, ["instant"]);
		atEnd = false;
		await act(async () => resizes[0]!.call());
		assert.equal(ends.length, 1);
		await click(host, "welcome-back-close");
		assert.equal(resizes.length, 0, "the closed card does not watch its size");
	});

	it("keeps the end in view when the scroll state says that the reader left it, but the reader is at the end", async () => {
		// The browser moves the scroll position back when the view gets taller, and use-stick-to-bottom reads that as a scroll up.
		atEnd = false;
		const size = (height: number, view: number, scrollTop: number) => {
			Object.defineProperty(find(document.body, "welcome-back")!, "offsetHeight", { configurable: true, value: height });
			Object.assign(transcript, { scrollTop });
			for (const [key, value] of Object.entries({ scrollHeight: 1000, clientHeight: view })) Object.defineProperty(transcript, key, { configurable: true, value });
		};
		await mount();
		size(170, 430, 399);
		act(() => resizes[0]!.call());
		assert.deepEqual(ends, ["instant"], "the card took 170 px and the reader was 1 px from the end");
		size(194, 406, 569);
		act(() => resizes[0]!.call());
		assert.equal(ends.length, 2, "the error line took 24 px");
		size(194, 406, 500);
		act(() => resizes[0]!.call());
		size(218, 382, 500);
		act(() => resizes[0]!.call());
		assert.equal(ends.length, 2, "the reader is 94 px over the end");
		size(218, 382, 618);
		act(() => resizes[0]!.call());
		ends = [];
		size(194, 406, 594);
		act(() => resizes[0]!.call());
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });
		assert.deepEqual(ends, ["instant", "instant"], "the error line went away: at once, and after the library read the scroll event");
		// The timer of the unmount must not reach the next test.
		await unmount();
		await new Promise((resolve) => setTimeout(resolve, 80));
	});

	it("follows the lesson again after the card closed at the end, and not when the reader is over the end", async () => {
		const size = (scrollTop: number) => {
			for (const [key, value] of Object.entries({ scrollHeight: 1000, clientHeight: 600, scrollTop })) Object.defineProperty(transcript, key, { configurable: true, value });
		};
		const later = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });
		// The browser moved the position back, and the library read it as a scroll up.
		atEnd = false;
		let host = await mount();
		size(400);
		await click(host, "welcome-back-close");
		await later();
		assert.deepEqual(ends, ["instant"]);
		await unmount();
		local.map.clear();
		ends = [];
		host = await mount();
		size(300);
		await click(host, "welcome-back-close");
		await later();
		assert.deepEqual(ends, []);
	});

	it("says that the chat could not go to the message (error state)", async () => {
		transcript.innerHTML = "";
		const host = await mount();
		await click(host, "welcome-back-last-link");
		assert.equal(find(host, "welcome-back-notice")!.textContent, "The chat could not go to this message. Try again.");
	});

	it("does not show after 1 day, in a practice session, or in the server's HTML", async () => {
		assert.ok(!find(await mount({ messages: lesson(1) }), "welcome-back"));
		await unmount();
		assert.ok(!find(await mount({ lesson: false }), "welcome-back"));
		assert.doesNotMatch(renderToStaticMarkup(element({})), /welcome-back/);
	});

	it("goes when the learner sends a message", async () => {
		const host = await mount();
		assert.ok(find(host, "welcome-back"));
		await act(async () => root!.render(element({ messages: [...lesson(3), { id: "m9", role: "user", content: "hi", timestamp: Date.now() } as unknown as LhMessage] })));
		assert.ok(!find(host, "welcome-back"));
	});

	it("stays closed when the lesson opens again, and shows after a newer gap", async () => {
		const old = lesson(9);
		const host = await mount({ messages: old });
		await click(host, "welcome-back-close");
		assert.ok(!find(host, "welcome-back"));
		await unmount();
		assert.ok(!find(await mount({ messages: old }), "welcome-back"));
		await unmount();
		assert.ok(find(await mount({ messages: old, chatId: "chat_2" }), "welcome-back"), "the close is for one lesson");
		await unmount();
		assert.ok(find(await mount({ messages: [...old, ...lesson(3)] }), "welcome-back"));
	});

	it("closes when the browser storage fails, also after the window gets the focus (error state)", async () => {
		storageFails = true;
		const host = await mount();
		await click(host, "welcome-back-close");
		assert.ok(!find(host, "welcome-back"));
		await act(async () => { window.dispatchEvent(new dom.window.Event("focus") as unknown as Event); });
		assert.ok(!find(host, "welcome-back"));
	});

	it("shows when the learner comes back to a window that stayed open", async () => {
		const realNow = Date.now;
		const messages = lesson(0);
		const host = await mount({ messages });
		assert.ok(!find(host, "welcome-back"));
		try {
			Date.now = () => realNow() + 3 * DAY;
			await act(async () => { window.dispatchEvent(new dom.window.Event("focus") as unknown as Event); });
			assert.ok(find(host, "welcome-back"));
		} finally {
			Date.now = realNow;
		}
	});

	it("shows only the last message link in a lesson with no plan (error state)", async () => {
		const host = await mount({ tree: null });
		assert.ok(find(host, "welcome-back-last-link"));
		for (const id of ["welcome-back-current", "welcome-back-next", "welcome-back-step-link", "welcome-back-warm-up"]) assert.ok(!find(host, id), id);
	});

	it("Warm me up starts a practice of the last steps with at most 3 problems", async () => {
		const host = await mount();
		await click(host, "welcome-back-warm-up");
		assert.deepEqual(posts, [{
			title: "Practice these steps of the lesson with me: Uneven pull, Two bulges. Give me at most 3 problems.",
			kind: "practice",
			practiceSource: { lessonChatId: "chat_1", stepIds: ["a", "b"], maxProblems: 3 },
		}]);
		assert.deepEqual(router.pushes, ["/chat/chat_w"]);
	});

	it("does not open the warm-up when the learner closed the card during a slow start, and deletes it", async () => {
		let send!: (res: Response) => void;
		answer = () => new Promise<Response>((resolve) => { send = resolve; });
		const host = await mount();
		await click(host, "welcome-back-warm-up");
		await click(host, "welcome-back-close");
		await act(async () => send(json({ id: "chat_late" })));
		assert.deepEqual(router.pushes, []);
		assert.deepEqual(deletes, ["/api/chats/chat_late?mode=preserve-graph"]);
	});

	it("shows a clear message when a step left the plan (error state)", async () => {
		answer = () => json({ error: "A step is no longer in the lesson plan. Open the plan again." }, 409);
		const host = await mount();
		await click(host, "welcome-back-warm-up");
		assert.equal(find(host, "welcome-back-error")!.textContent, "A step is no longer in the lesson plan. Open the plan again.");
		assert.deepEqual(router.pushes, []);
	});

	it("opens the setup without model access (error state)", async () => {
		answer = () => json({ error: "No model configured", code: "models_not_configured", missing: ["strong"] }, 503);
		const host = await mount();
		await click(host, "welcome-back-warm-up");
		assert.ok(document.querySelector('[data-testid="setup-close"]'));
		assert.deepEqual(router.pushes, []);
	});

	it("says that the practice could not start when the connection fails, and lets the learner try again (error state)", async () => {
		answer = () => { throw new TypeError("Failed to fetch"); };
		const host = await mount();
		await click(host, "welcome-back-warm-up");
		assert.equal(find(host, "welcome-back-error")!.textContent, "The practice could not start. Check the connection, and then try again.");
		assert.deepEqual(router.pushes, []);
		answer = () => json({ id: "chat_w", title: "x" });
		await click(host, "welcome-back-warm-up");
		assert.ok(!find(host, "welcome-back-error"));
		assert.deepEqual(router.pushes, ["/chat/chat_w"]);
	});

	it("says when the step link shows the nearest message", async () => {
		const messages = lesson(3);
		// The first message of step b has no text, so the transcript has no anchor for it.
		const first = messages[1] as unknown as { content: { type: string }[] };
		first.content = first.content.filter((part) => part.type !== "text");
		const host = await mount({ messages });
		await click(host, "welcome-back-step-link");
		assert.deepEqual([...transcript.querySelectorAll(".lh-source-highlight")].map((el) => el.id), ["message-m3"]);
		assert.equal(find(host, "welcome-back-notice")!.textContent, "The first message of this step is not in the chat history. This is the nearest message.");
	});

	it("shows the first step as the next one, with no warm-up, when no step started (error state)", async () => {
		const [first] = lesson(3);
		const plain = { ...first, content: [{ type: "text", text: "Hello" }] } as unknown as LhMessage;
		const host = await mount({ messages: [plain] });
		assert.match(find(host, "welcome-back-next")!.textContent!, /Uneven pull/);
		assert.ok(find(host, "welcome-back-last-link"));
		for (const id of ["welcome-back-current", "welcome-back-step-link", "welcome-back-warm-up"]) assert.ok(!find(host, id), id);
	});
});
