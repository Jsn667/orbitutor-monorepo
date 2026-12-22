"use client";
/**
 * "Run setup again" (slice L7): Settings asks the app shell's onboarding
 * host to open the wizard at its first page. A window event, the same
 * pattern as the settings signal: the two live in different subtrees.
 */

export const OPEN_ONBOARDING_EVENT = "lh:open-onboarding";

export function openOnboarding(): void {
	window.dispatchEvent(new CustomEvent(OPEN_ONBOARDING_EVENT));
}

/** Returns an unsubscribe. */
export function onOpenOnboarding(handler: () => void): () => void {
	window.addEventListener(OPEN_ONBOARDING_EVENT, handler);
	return () => window.removeEventListener(OPEN_ONBOARDING_EVENT, handler);
}
