"use client";

import { useLayoutEffect, type RefObject } from "react";

/**
 * The home screen's floating controls: the header on the left (sidebar
 * toggle, folder filter, study days) and the graph's column on the right
 * (search, Chains, Extract files, settings). They share one 36px row, so
 * the right column must know where the left controls end.
 *
 * The home root gets:
 * - `--home-left`: where the left controls end, with a gap. The right column
 *   limits its width with it, and its search box shrinks.
 * - `data-short`: the left controls use their short form.
 * - `data-icons`: also the right buttons show only their icons.
 */

// Both limits include the worst case: a filter with a long folder name, and
// the window buttons of the desktop app (left on macOS, right on Windows).
/** Below this width, the words "study days" have no room. */
export const SHORT_BELOW_PX = 840;
/** Below this width, the right buttons have no room for their words. */
export const ICONS_BELOW_PX = 660;
/** The gap between the left and the right controls. */
const GAP_PX = 8;

export function homeChrome(rootWidth: number, leftEnd: number): { short: boolean; icons: boolean; left: number } {
	return { short: rootWidth < SHORT_BELOW_PX, icons: rootWidth < ICONS_BELOW_PX, left: Math.ceil(leftEnd) + GAP_PX };
}

/** Keep the values on `root` current. `left` holds the left controls. */
export function useHomeChrome(root: RefObject<HTMLElement | null>, left: RefObject<HTMLElement | null>): void {
	useLayoutEffect(() => {
		const home = root.current;
		const controls = left.current;
		if (!home || !controls || typeof ResizeObserver === "undefined") return;
		const update = () => {
			const width = home.clientWidth;
			// Hidden or not laid out yet: keep the last values.
			if (width === 0) return;
			const chrome = homeChrome(width, controls.offsetLeft + controls.offsetWidth);
			home.toggleAttribute("data-short", chrome.short);
			home.toggleAttribute("data-icons", chrome.icons);
			home.style.setProperty("--home-left", `${chrome.left}px`);
		};
		// A change of the short form changes the left controls: the observer then runs again.
		const observer = new ResizeObserver(update);
		observer.observe(home);
		observer.observe(controls);
		update();
		return () => observer.disconnect();
	}, [root, left]);
}
