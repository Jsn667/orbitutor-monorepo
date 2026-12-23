/**
 * The due steps in the browser (slice L3, docs/practice/PLAN.md 4.6): one
 * shared copy of GET /api/practice/due for the home section (web app: on
 * /chat/new) and the sidebar count, so both always show the same list with one read.
 *
 * It reads again when a turn settles (the server writes the review before
 * that event), when the session list changes (a deleted lesson), when the
 * event channel connects again, when the window gets focus, and at midnight.
 */
import { useEffect, useSyncExternalStore } from "react";
import { dueToday, localDayNumber, parsePracticeDueResponse, type DueStepView } from "@orbitutor/core";
import { useServerEvent, useServerResync } from "#ui/components/server-events.tsx";

export interface DuePractice {
	/** The last good answer; null before the first one. */
	steps: DueStepView[] | null;
	/** True when the last read failed. `steps` keeps the last good answer. */
	failed: boolean;
	/** Epoch ms of the last read: the "now" of the list and its texts. */
	checkedAt: number;
	/** True when the home section shows its rows (false: folded). */
	open: boolean;
}

/** A focus within this time of the last read does not read again. */
export const DUE_FOCUS_REFRESH_MS = 60_000;

/** Events that come in this time make one read (a deleted folder sends one
 *  event for each session). The same time as the session list. */
export const DUE_EVENT_DELAY_MS = 250;

const EMPTY: DuePractice = { steps: null, failed: false, checkedAt: 0, open: true };
let current = EMPTY;
let latest = 0;
let queued = false;
let eventTimer: ReturnType<typeof setTimeout> | undefined;
let lastRead = Number.NEGATIVE_INFINITY;
const listeners = new Set<() => void>();

function publish(next: DuePractice): void {
	current = next;
	for (const listener of [...listeners]) listener();
}

async function read(): Promise<void> {
	const request = ++latest;
	clearTimeout(eventTimer); // this read has the news of the events before it
	lastRead = Date.now();
	let steps: DueStepView[] | null = null;
	try {
		const res = await fetch("/api/practice/due");
		steps = res.ok ? (parsePracticeDueResponse(await res.json())?.steps ?? null) : null;
	} catch (error) {
		console.error("[due practice]", error);
	}
	// Only the answer to the latest read shows.
	if (request !== latest) return;
	publish({ ...current, steps: steps ?? current.steps, failed: steps === null, checkedAt: Date.now() });
}

/** Read the list again. Several calls in one tick (the home section and the
 *  sidebar hear the same event) make one read. */
export function refreshDuePractice(): void {
	if (queued) return;
	queued = true;
	queueMicrotask(() => {
		queued = false;
		void read();
	});
}

/** Read the list again after an event, when no other event follows soon. */
function refreshSoon(): void {
	clearTimeout(eventTimer);
	eventTimer = setTimeout(refreshDuePractice, DUE_EVENT_DELAY_MS);
}

/** Fold or unfold the home section. It stays so until the next load of the
 *  app. */
export function setDuePracticeOpen(open: boolean): void {
	publish({ ...current, open });
}

/** Forget the list (tests). */
export function resetDuePractice(): void {
	latest += 1;
	clearTimeout(eventTimer);
	lastRead = Number.NEGATIVE_INFINITY;
	current = EMPTY;
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
		if (listeners.size === 0) clearTimeout(eventTimer);
	};
}

/** The next local midnight after `now`. */
function nextMidnight(now: number): number {
	return new Date(now).setHours(24, 0, 0, 0);
}

/** The due steps of the learner's day, most overdue first. */
export interface DuePracticeToday {
	steps: DueStepView[];
	failed: boolean;
	open: boolean;
	now: number;
}

export function useDuePractice(): DuePracticeToday {
	const state = useSyncExternalStore(subscribe, () => current, () => EMPTY);
	useEffect(() => {
		refreshDuePractice();
		const onFocus = () => {
			if (Date.now() - lastRead >= DUE_FOCUS_REFRESH_MS) refreshDuePractice();
		};
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, []);
	// These hooks give the hub a new function for each part. The hub keeps a
	// function one time, so with a shared one the first part to go would also
	// end the events of the other part.
	useServerEvent("turn-settled", refreshSoon);
	useServerEvent("chats-changed", refreshSoon);
	useServerResync(refreshDuePractice);
	// A window that stays in front all night gets no focus event.
	useEffect(() => {
		if (state.checkedAt === 0) return;
		const midnight = nextMidnight(state.checkedAt);
		let timer: ReturnType<typeof setTimeout>;
		const wait = () => {
			timer = setTimeout(() => {
				// The timer can fire before midnight when the clock was corrected.
				if (Date.now() < midnight) wait();
				// The first of the two parts reads; the other one finds a new read.
				else if (localDayNumber(lastRead) !== localDayNumber(Date.now())) refreshDuePractice();
			}, midnight - Date.now());
		};
		wait();
		return () => clearTimeout(timer);
	}, [state.checkedAt]);
	return { steps: dueToday(state.steps ?? [], state.checkedAt), failed: state.failed, open: state.open, now: state.checkedAt };
}
