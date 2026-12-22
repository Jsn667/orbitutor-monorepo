/**
 * The transcript follows its end (src/components/ai-elements/use-follow-end.ts).
 * These tests use the real use-stick-to-bottom with a small layout model: the
 * browser changes `scrollTop` on its own, and sends the scroll event later
 * than the library expects. That order was measured in Chrome.
 */
import { act, createRef } from "react";
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { StickToBottomContext } from "use-stick-to-bottom";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
	getComputedStyle: () => ({ overflow: "auto", scrollBehavior: "auto" }),
	requestAnimationFrame: (call: FrameRequestCallback) => setTimeout(() => call(performance.now()), 16),
});

/** Linkedom ignores `capture`. A browser calls the capture listeners of the
 *  target first, so keep them first in the list. */
const scrollListeners = new Map<EventTarget, { call: () => void; capture: boolean }[]>();
const proto = dom.window.HTMLElement.prototype;
const { addEventListener, removeEventListener } = proto;
proto.addEventListener = function (this: HTMLElement, type: string, call: never, options?: AddEventListenerOptions | boolean) {
	if (type !== "scroll") return addEventListener.call(this, type, call, options);
	const capture = typeof options === "object" ? !!options.capture : !!options;
	const list = scrollListeners.get(this) ?? [];
	list.push({ call, capture });
	scrollListeners.set(this, list.sort((a, b) => Number(b.capture) - Number(a.capture)));
} as typeof proto.addEventListener;
proto.removeEventListener = function (this: HTMLElement, type: string, call: never, options?: EventListenerOptions | boolean) {
	if (type !== "scroll") return removeEventListener.call(this, type, call, options);
	scrollListeners.set(this, (scrollListeners.get(this) ?? []).filter((entry) => entry.call !== call));
} as typeof proto.removeEventListener;
after(() => { Object.assign(proto, { addEventListener, removeEventListener }); });

const observers: { element: Element; call: (entries: unknown[]) => void }[] = [];
globalThis.ResizeObserver = class {
	#call: (entries: unknown[]) => void;
	constructor(call: (entries: unknown[]) => void) { this.#call = call; }
	observe(element: Element) { observers.push({ element, call: this.#call }); }
	unobserve() {}
	disconnect() { for (let i = observers.length - 1; i >= 0; i--) if (observers[i]!.call === this.#call) observers.splice(i, 1); }
} as unknown as typeof ResizeObserver;

const { Conversation, ConversationContent } = await import("../src/components/ai-elements/conversation.tsx");

const context = createRef<StickToBottomContext>();
let root: Root;
let view: HTMLElement;
let layout: { top: number; view: number; content: number };
const wait = (ms = 40) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const scrolled = async () => {
	act(() => { for (const { call } of scrollListeners.get(view) ?? []) (call as (event: unknown) => void)({ target: view }); });
	await wait();
};
const resize = (element: Element | null) => act(() => { for (const o of [...observers]) if (o.element === element) o.call([{ contentRect: { height: layout.content } }]); });
const resized = async (element: Element | null) => {
	resize(element);
	await wait();
};
const toEnd = () => layout.content - layout.view - layout.top;
const follows = () => context.current!.state.isAtBottom;
/** The browser's own correction: rows over the view get smaller by `above`,
 *  and `below` px of new content come at the end. The scroll event comes after
 *  the library forgot the size change. */
const correct = async (above: number, below = 0) => {
	layout.content += below - above;
	layout.top -= above;
	resize(context.current!.contentRef.current);
	context.current!.state.resizeDifference = 0;
	await scrolled();
};
const press = (type: string, init: object, target: EventTarget = view) => act(() => { target.dispatchEvent(Object.assign(new dom.window.Event(type, { bubbles: true }), init)); });

const add = (tag: string) => document.body.appendChild(document.createElement(tag));
const field = () => add("textarea");

beforeEach(async () => {
	layout = { top: 0, view: 740, content: 40_000 };
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => root.render(<Conversation initial="instant" contextRef={context}><ConversationContent>rows</ConversationContent></Conversation>));
	view = context.current!.scrollRef.current!;
	const max = () => layout.content - layout.view;
	Object.defineProperties(view, {
		scrollTop: { configurable: true, get: () => layout.top, set: (value: number) => { layout.top = Math.max(0, Math.min(value, max())); } },
		clientHeight: { configurable: true, get: () => layout.view },
		scrollHeight: { configurable: true, get: () => layout.content },
	});
	// The lesson opens at its end.
	await resized(context.current!.contentRef.current);
	await resized(view);
	await scrolled();
	assert.equal(toEnd(), 1);
	assert.equal(follows(), true);
});
afterEach(async () => {
	await act(async () => root.unmount());
	assert.equal(observers.length, 0, "no observer stays");
	// The library leaves its own listener, so count only the capture listeners.
	assert.equal((scrollListeners.get(view) ?? []).filter((entry) => entry.capture).length, 0, "no scroll listener stays");
	document.body.replaceChildren();
	scrollListeners.clear();
});

describe("the transcript of an untouched lesson", () => {
	it("still follows after the browser corrects the position for rows that got smaller", async () => {
		await correct(356);
		assert.equal(toEnd(), 1);
		assert.equal(follows(), true);
	});

	it("still follows when new content comes with the correction", async () => {
		await correct(760, 870);
		assert.equal(follows(), true);
		for (let i = 0; i < 100 && toEnd() > 1; i++) await wait(50);
		assert.ok(toEnd() <= 1, `the end is in view, not ${toEnd()} px away`);
	});

	it("still follows after the view gets taller", async () => {
		layout.view += 170;
		layout.top = layout.content - layout.view;
		await resized(view);
		await scrolled();
		assert.equal(follows(), true);
	});

	it("keeps the end in view when the view gets shorter", async () => {
		layout.view -= 170;
		assert.equal(toEnd(), 171);
		await resized(view);
		assert.equal(toEnd(), 1);
		assert.equal(follows(), true);
	});
});

describe("a reader who left the end", () => {
	const stays = async (top: number) => {
		assert.equal(follows(), false);
		await correct(300, 900);
		layout.view -= 100;
		await resized(view);
		await scrolled();
		await wait(100);
		assert.equal(follows(), false);
		assert.equal(layout.top, top - 300, "only the browser moved the position");
	};

	it("is not moved after a scroll up", async () => {
		layout.top -= 500;
		await scrolled();
		await stays(layout.top);
	});

	it("is not moved after a link", async () => {
		act(() => context.current!.stopScroll());
		layout.top = 9_000;
		await scrolled();
		await stays(9_000);
	});

	it("follows again after a scroll to the end while content comes", async () => {
		layout.top -= 500;
		await scrolled();
		layout.content += 200;
		layout.top = layout.content - layout.view;
		await scrolled();
		assert.equal(follows(), true);
	});

	const inputs: [string, () => void][] = [
		...["ArrowUp", "PageUp", "Home", " "].map((key): [string, () => void] => [`the key "${key}"`, () => press("keydown", { key })]),
		["the page in focus and a key", () => press("keydown", { key: "PageUp" }, document.body)],
		// The browser scrolls to the new focus, also from the composer.
		["Tab", () => press("keydown", { key: "Tab" }, field())],
		// The library does not get a wheel over the dock (dock-height.ts forwards it) or over a code block.
		["the wheel over the composer", () => press("wheel", { deltaY: -100 }, document.body)],
		["the scroll bar", () => press("pointerdown", {})],
		["a touch", () => press("touchmove", {})],
	];
	for (const [name, input] of inputs) {
		it(`leaves the end with ${name}, also when content comes at the same time`, async () => {
			input();
			layout.content += 80;
			layout.top -= 600;
			await scrolled();
			await stays(layout.top);
		});
	}
});

describe("input that does not scroll the transcript", () => {
	it("does not stop the follow: a released pointer, a key in a field", async () => {
		press("pointerdown", {});
		press("pointerup", {});
		await correct(100);
		assert.equal(follows(), true);
		// Chrome can omit the release of the scroll bar: the next move tells it.
		press("pointerdown", {});
		press("pointermove", { buttons: 0 });
		await correct(100);
		assert.equal(follows(), true);
		press("keydown", { key: "ArrowUp" }, field());
		press("keydown", { key: "Enter" });
		press("wheel", { deltaY: 100 });
		await correct(100);
		assert.equal(follows(), true);
	});

	it("does not stop the follow: Space on a button, for example to close the card over the transcript", async () => {
		const inside = document.createElement("button");
		view.appendChild(inside);
		for (const button of [add("button"), inside]) {
			press("keydown", { key: " " }, button);
			layout.view += 100;
			layout.top = layout.content - layout.view;
			await scrolled();
			assert.equal(follows(), true);
		}
	});

	it("does not stop the follow when the reader is still at the end: Tab to the card, then a fast close", async () => {
		press("keydown", { key: "Tab" });
		press("keydown", { key: "Enter" }, add("button"));
		layout.view += 100;
		layout.top = layout.content - layout.view;
		await scrolled();
		assert.equal(follows(), true);
	});

	it("does not stop the follow later than a moment after the key", async () => {
		press("keydown", { key: "PageUp" });
		await wait(1_100);
		await correct(100);
		assert.equal(follows(), true);
	});
});
