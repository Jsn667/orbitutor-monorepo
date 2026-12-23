/**
 * The home screen's floating controls share one row: the hook tells the
 * graph's column where the left controls end, and which form fits.
 */
import React, { act, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { homeChrome, ICONS_BELOW_PX, SHORT_BELOW_PX, useHomeChrome } from "../src/components/home-chrome.ts";

const dom = parseHTML("<html><body></body></html>");
let run: () => void = () => {};
let stopped = 0;
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	IS_REACT_ACT_ENVIRONMENT: true,
	ResizeObserver: class {
		constructor(callback: () => void) { run = callback; }
		observe() {}
		disconnect() { stopped++; }
	},
});
after(() => { delete (globalThis as Record<string, unknown>).ResizeObserver; });

it("uses the short form and then the icons when the home screen gets narrow", () => {
	assert.deepEqual(homeChrome(SHORT_BELOW_PX, 200.4), { short: false, icons: false, left: 209 });
	assert.deepEqual(homeChrome(SHORT_BELOW_PX - 1, 120), { short: true, icons: false, left: 128 });
	assert.deepEqual(homeChrome(ICONS_BELOW_PX, 120), { short: true, icons: false, left: 128 });
	assert.deepEqual(homeChrome(ICONS_BELOW_PX - 1, 120), { short: true, icons: true, left: 128 });
});

it("keeps the values on the home screen current, and keeps them while it is hidden", async () => {
	const size = { home: 1200, left: 180 };
	function Home() {
		const root = useRef<HTMLDivElement>(null);
		const left = useRef<HTMLDivElement>(null);
		useHomeChrome(root, left);
		return (
			<div data-testid="home" ref={(el) => { root.current = el; if (el) Object.defineProperty(el, "clientWidth", { get: () => size.home, configurable: true }); }}>
				<div ref={(el) => { left.current = el; if (el) { Object.defineProperty(el, "offsetLeft", { get: () => 12, configurable: true }); Object.defineProperty(el, "offsetWidth", { get: () => size.left, configurable: true }); } }} />
			</div>
		);
	}
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => root.render(<Home />));
	const home = host.querySelector<HTMLElement>('[data-testid="home"]')!;
	const state = () => [home.style.getPropertyValue("--home-left"), home.hasAttribute("data-short"), home.hasAttribute("data-icons")];
	assert.deepEqual(state(), ["200px", false, false]);
	Object.assign(size, { home: 352, left: 100 });
	run();
	assert.deepEqual(state(), ["120px", true, true]);
	size.home = 0;
	run();
	assert.deepEqual(state(), ["120px", true, true]);
	Object.assign(size, { home: 640, left: 230 });
	run();
	assert.deepEqual(state(), ["250px", true, false]);
	await act(async () => root.unmount());
	assert.equal(stopped, 1);
});
