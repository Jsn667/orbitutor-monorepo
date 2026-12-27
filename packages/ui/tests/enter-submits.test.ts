/**
 * enter-submits + focus-hygiene — the pointer/keyboard Enter split and the
 * transient-control blur (owner, keyboard round 2026-10-10).
 *
 * The regression this pins: clicking a transcript control (a thinking
 * toggle) left focus on its <button>; the learner's next Enter re-activated
 * the toggle instead of submitting. The law now: Enter from a
 * POINTER-focused transcript button submits (the window listener also
 * preventDefaults, suppressing the default activation underneath);
 * keyboard-focused buttons and buttons inside open overlays (menus walk
 * focus with arrows, dialogs are their own layer) keep native Enter.
 */
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { describe, it } from "node:test";
import { buttonKeepsNativeEnter } from "../src/components/enter-submits.ts";
import { focusedByKeyboard, trackFocusOrigin } from "../src/components/focus-origin.ts";
import { blurAfterPointerClick } from "../src/components/focus-hygiene.ts";

const { document } = parseHTML("<html><body></body></html>");

function buttonIn(attrs: Record<string, string>): HTMLElement {
	const host = document.createElement("div");
	for (const [k, v] of Object.entries(attrs)) host.setAttribute(k, v);
	const b = document.createElement("button");
	b.type = "button";
	host.appendChild(b);
	document.body.appendChild(host);
	return b;
}

const send = (target: { dispatchEvent(event: never): unknown }, type: string) => target.dispatchEvent(new (document.defaultView as unknown as { Event: typeof Event }).Event(type, { bubbles: true }) as never);

describe("buttonKeepsNativeEnter (the pointer/keyboard Enter split)", () => {
	it("a transcript button (pointer-focused) does NOT keep native Enter — Enter submits", () => {
		const b = buttonIn({});
		assert.equal(buttonKeepsNativeEnter(b), false);
	});

	it("a keyboard-focused button keeps native Enter; the Enter key press does not make a clicked button one", () => {
		const b = buttonIn({});
		const off = trackFocusOrigin(document as unknown as Document);
		try {
			send(document, "keydown");
			send(b, "focusin");
			assert.equal(buttonKeepsNativeEnter(b), true);
			send(b, "pointerdown");
			send(b, "keydown");
			assert.equal(buttonKeepsNativeEnter(b), false);
		} finally { off(); }
	});

	it("buttons inside overlays keep native Enter: hand-rolled menu, Radix popper, dialog, menu role", () => {
		assert.equal(buttonKeepsNativeEnter(buttonIn({ "data-lh-menu": "" })), true);
		assert.equal(
			buttonKeepsNativeEnter(buttonIn({ "data-radix-popper-content-wrapper": "" })),
			true,
		);
		assert.equal(buttonKeepsNativeEnter(buttonIn({ role: "dialog" })), true);
		assert.equal(buttonKeepsNativeEnter(buttonIn({ role: "menu" })), true);
	});

});

describe("focusedByKeyboard (what gave the element its focus)", () => {
	const active = Object.getOwnPropertyDescriptor(document, "activeElement");
	const setActive = (el: Element) => Object.defineProperty(document, "activeElement", { configurable: true, get: () => el });
	it("keeps the origin when the window loses the focus and gets it back, also after keys", () => {
		const b = buttonIn({});
		const off = trackFocusOrigin(document as unknown as Document);
		try {
			send(b, "pointerdown");
			send(b, "focusin");
			send(b, "keydown"); // the first key of a shortcut that leaves the window
			setActive(b);
			send(b, "focusout");
			send(b, "focusin");
			assert.equal(focusedByKeyboard(b), false);
		} finally { off(); if (active) Object.defineProperty(document, "activeElement", active); else Reflect.deleteProperty(document, "activeElement"); }
	});
	it("reads the origin again when the focus left the element and came back with a key", () => {
		const b = buttonIn({});
		const off = trackFocusOrigin(document as unknown as Document);
		try {
			send(b, "pointerdown");
			send(b, "focusin");
			setActive(document.body);
			send(b, "focusout");
			send(document, "keydown");
			send(b, "focusin");
			assert.equal(focusedByKeyboard(b), true);
		} finally { off(); if (active) Object.defineProperty(document, "activeElement", active); else Reflect.deleteProperty(document, "activeElement"); }
	});
});

describe("blurAfterPointerClick (focus hygiene)", () => {
	it("a POINTER click (detail > 0) blurs the transient control", () => {
		const b = buttonIn({});
		let blurred = false;
		b.blur = () => {
			blurred = true;
		};
		blurAfterPointerClick({ detail: 1, currentTarget: b });
		assert.equal(blurred, true);
	});

	it("a KEYBOARD-activated click (detail 0) keeps focus", () => {
		const b = buttonIn({});
		let blurred = false;
		b.blur = () => {
			blurred = true;
		};
		blurAfterPointerClick({ detail: 0, currentTarget: b });
		assert.equal(blurred, false);
	});
});
