"use client";

import { useEffect } from "react";
import { useStickToBottomContext } from "use-stick-to-bottom";

/** A smooth scroll from a key, or the end of a touch, goes on for a moment. */
const READER_MS = 1_000;
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
const FIELDS = "input, textarea, select, [contenteditable]:not([contenteditable=false])";
/** Space presses these, and does not scroll. */
const CONTROLS = "button, summary, [role=button]";

/** Tells whether a key can scroll the transcript. Tab can, from each place:
 *  the browser scrolls to the new focus. */
function scrolls({ key, target }: KeyboardEvent): boolean {
	if (key === "Tab") return true;
	const at = target as Partial<Element>;
	return SCROLL_KEYS.has(key) && !at.closest?.(FIELDS) && !(key === " " && at.closest?.(CONTROLS));
}

/** Tells whether the reader scrolls `view` now. The library reads the wheel
 *  itself, but not over the dock (`forwardDockWheel`) or over a code block. */
function watchReader(view: HTMLElement, signal: AbortSignal): () => boolean {
	let held = false;
	let last = -Infinity;
	const now = () => { last = performance.now(); };
	const release = () => { held = false; };
	const passive = { passive: true, signal };
	view.addEventListener("pointerdown", () => { held = true; }, passive);
	view.addEventListener("touchmove", now, passive);
	document.addEventListener("pointerup", release, passive);
	document.addEventListener("pointercancel", release, passive);
	// The browser can omit the release of the scroll bar.
	document.addEventListener("pointermove", (event) => { if (event.buttons === 0) release(); }, passive);
	document.addEventListener("keydown", (event) => { if (scrolls(event)) now(); }, passive);
	document.addEventListener("wheel", (event) => { if (event.deltaY < 0) now(); }, passive);
	return () => held || performance.now() - last < READER_MS;
}

/**
 * Keeps use-stick-to-bottom at the end while the reader is there. The library
 * watches only the size of the content, and it reads each smaller `scrollTop`
 * as a scroll up. Two cases are not a scroll up:
 *
 * - The browser corrects `scrollTop` itself: older rows get their real height
 *   (`content-visibility`), or the view gets taller. The library ignores this
 *   only for about one frame, and the scroll event can come later. Then it
 *   does not follow the next reply. Thus, before the library reads the event,
 *   give it the corrected position as the known one.
 * - The view gets shorter: the last lines go out of view. Go to the end again.
 *
 * A reader who scrolls up or uses a link stays where they are: `watchReader`
 * keeps their scrolls for the library, and `stopScroll` is not undone here.
 *
 * `lastScrollTop` and `ignoreScrollToTop` are internal state of the library.
 * After an update of use-stick-to-bottom, check this file again.
 */
export function useFollowEnd(): void {
	const { scrollRef, scrollToBottom, state } = useStickToBottomContext();
	useEffect(() => {
		const view = scrollRef.current;
		if (!view) return;
		const listeners = new AbortController();
		const readerScrolls = watchReader(view, listeners.signal);

		let { scrollHeight, clientHeight } = view;
		const onScroll = () => {
			const resized = view.scrollHeight !== scrollHeight || view.clientHeight !== clientHeight;
			({ scrollHeight, clientHeight } = view);
			const { scrollTop } = view;
			const known = Math.max(state.lastScrollTop ?? 0, state.ignoreScrollToTop ?? 0);
			if (!resized || scrollTop >= known) return;
			// Still at the end (the end of the library is 1 px off): no scroll up, whatever the reader pressed.
			const atEnd = scrollHeight - clientHeight - scrollTop <= 1;
			if (!atEnd && readerScrolls()) return;
			state.lastScrollTop = scrollTop;
			state.ignoreScrollToTop = undefined;
		};
		// Capture: before the library's own listener on the same element.
		view.addEventListener("scroll", onScroll, { capture: true, passive: true });

		let height = view.clientHeight;
		const observer = new ResizeObserver(() => {
			const shorter = view.clientHeight < height;
			height = view.clientHeight;
			if (shorter && state.isAtBottom) void scrollToBottom("instant");
		});
		observer.observe(view);
		return () => {
			listeners.abort();
			view.removeEventListener("scroll", onScroll, { capture: true });
			observer.disconnect();
		};
	}, [scrollRef, scrollToBottom, state]);
}
