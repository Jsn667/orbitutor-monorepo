"use client";

/**
 * What gave the focused element its focus: a key or the pointer.
 *
 * ":focus-visible" cannot answer this for a key handler: in Chromium, the key
 * press itself makes a clicked link or button match it, before the handler
 * runs. Thus a click on a link and then Enter looks like Tab and then Enter.
 */

let lastInput: "keyboard" | "pointer" = "keyboard";
let focused: { element: EventTarget | null; byKeyboard: boolean } | null = null;

const onKeyDown = () => { lastInput = "keyboard"; };
const onPointerDown = (e: Event) => {
	lastInput = "pointer";
	// A click on the element that has the focus sends no focus event.
	if (focused && (focused.element as Node).contains(e.target as Node)) focused.byKeyboard = false;
};
const onFocusIn = (e: Event) => {
	if (focused?.element !== e.target) focused = { element: e.target, byKeyboard: lastInput === "keyboard" };
};
const onFocusOut = (e: Event) => {
	// When the window loses the focus, the element stays the active one and
	// gets the focus again later: it keeps its origin.
	if ((e.target as Node).ownerDocument?.activeElement !== e.target) focused = null;
};

/** Mounted one time for the page (InteractionLayersProvider). */
export function trackFocusOrigin(doc: Document): () => void {
	const listeners = [["keydown", onKeyDown], ["pointerdown", onPointerDown], ["focusin", onFocusIn], ["focusout", onFocusOut]] as const;
	for (const [type, listener] of listeners) doc.addEventListener(type, listener, true);
	return () => {
		for (const [type, listener] of listeners) doc.removeEventListener(type, listener, true);
		focused = null;
		lastInput = "keyboard";
	};
}

/** True when Tab, an arrow key or another key moved the focus to this element. */
export function focusedByKeyboard(element: Element): boolean {
	return focused?.element === element && focused.byKeyboard;
}
