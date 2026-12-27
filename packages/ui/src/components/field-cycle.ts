"use client";

import { useEffect } from "react";
import { focusedByKeyboard } from "./focus-origin";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";

/**
 * TAB CYCLES THE ACTIVE SURFACE'S TEXT FIELDS (owner, keyboard round
 * 2026-10-06): forward-only, wrapping; Tab from outside the chain
 * focuses the FIRST field — "navigate in". Shift+Tab is NOT ours (the
 * global thinking-level cycle owns it — owner ruling the same round),
 * so there is no reverse gear; the chain wraps.
 *
 * The event (not a prop bridge): the global Tab handler dispatches
 * `lh:kbd-cycle-fields` and each composer-bearing surface answers with
 * its own chain, gathered at event time from live DOM — the fields
 * mount/unmount with the docks, so a query beats stale refs. The quiz
 * dock's own Tab claim (rows ↔ thinking, while an option question is
 * expanded) stops propagation at the document level, so this hook only
 * ever hears Tab on surfaces WITHOUT an active claim — no double act.
 */
export function useFieldCycle(fields: () => readonly HTMLElement[]) {
	const controller = useOptionalInteractionLayers();
	useEffect(() => {
		const onCycle = () => {
			const list = fields().filter((el) => isInteractionScopeEligible(el, controller));
			if (list.length === 0) return;
			const active = document.activeElement;
			const idx = active ? list.findIndex((el) => el === active || el.contains(active)) : -1;
			if (idx < 0) {
				list[0]!.focus();
				return;
			}
			list[(idx + 1) % list.length]!.focus();
		};
		window.addEventListener("lh:kbd-cycle-fields", onCycle);
		return () => window.removeEventListener("lh:kbd-cycle-fields", onCycle);
	}, [fields, controller]);
}

const inBanner = (el: Element | null) => !!el?.closest?.('[data-testid="chat-error-banner"]');

/** An open question owns Tab. After its last field, its walk has the actions of
 *  the chat's error banner. False: the walk goes on in the question. */
export function focusNextBannerAction(active: Element | null, lastField: Element | null): boolean {
	if (!inBanner(active) && !lastField?.contains(active)) return false;
	const actions = [...document.querySelectorAll<HTMLElement>('[data-testid="chat-error-banner"] a, [data-testid="chat-error-banner"] button')];
	const next = actions[actions.findIndex((el) => el === active) + 1];
	next?.focus();
	return !!next;
}

/** Enter and Space belong to a banner action that Tab reached, not to the open question. */
export function bannerActionOwnsKey(key: string, target: Element | null): boolean {
	return (key === "Enter" || key === " ") && inBanner(target) && focusedByKeyboard(target!);
}

/**
 * The controls of the due list and the study days on the start screen (the
 * desktop's home, the web app's /chat/new). The Tab chain has them after the
 * message box: the browser's own Tab walk is off, so this chain is the only
 * keyboard way to them.
 */
export function startScreenControls(): HTMLElement[] {
	return Array.from(document.querySelectorAll<HTMLElement>('[data-testid="due-practice"] button, [data-testid="study-summary"] button'));
}
