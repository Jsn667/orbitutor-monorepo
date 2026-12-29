/**
 * Slice L3 (docs/practice/PLAN.md 4.6): the due steps of all lessons, from
 * the computer (`GET /api/practice/due` through the gateway). The phone keeps
 * the last known list in memory, the same as the strength rings. The list
 * belongs to one pairing: after a new pairing, the old computer's list never
 * shows.
 */
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import { useConnection, useMacFetch } from "./connection-context";
import { isReady } from "./connection-monitor";
import { useServerEvent, useServerResync } from "./server-events-context";
import { failure } from "./sessions";
import { dueToday, parsePracticeDueResponse, type DueStepView } from "./shared";
import { describeError, UserFacingError, userMessage, type UserMessage } from "./user-error";

export const DUE_UPDATE_NEEDED = userMessage(
	"Update OrbiTutor on your computer to see your due practice.",
);
export const DUE_BODY_NOT_VALID = userMessage(
	"The computer sent due practice that the phone cannot read. Update OrbiTutor on the computer.",
);

/** The due list of the computer. Throws a UserFacingError or a SessionApiError. */
export async function readPracticeDue(fetchImpl: typeof fetch): Promise<DueStepView[]> {
	const res = await fetchImpl("/api/practice/due");
	// An older computer has no such route on its allow list (403) or at all (404).
	if (res.status === 403 || res.status === 404) throw new UserFacingError(DUE_UPDATE_NEEDED);
	if (!res.ok) throw await failure(res);
	const body = parsePracticeDueResponse(await res.json().catch(() => null));
	if (!body) throw new UserFacingError(DUE_BODY_NOT_VALID);
	return body.steps;
}

/** Events that come in this time make one read (a deleted folder sends one
 *  event for each session). The same time as the desktop. */
const EVENT_DELAY_MS = 250;

interface KnownDue {
	/** The pairing that gave the list, or THIS_PHONE. */
	pairing: string;
	steps: DueStepView[];
	updatedAt: number;
}

/** In place of a pairing, for the lessons of this phone. No token has a space. */
const THIS_PHONE = "this phone";

let lastKnown: KnownDue | null = null;

/** Forget the last known list (tests). */
export function clearLastKnownDue(): void {
	lastKnown = null;
}

export interface DuePractice {
	/** The steps that are due on the phone's day (the last known list after a failure). */
	steps: DueStepView[];
	/** Epoch ms of the read that gave `steps`; null when nothing is known. */
	updatedAt: number | null;
	/** Why the last read failed; null after a good read. */
	error: UserMessage | null;
	/** True when the phone cannot reach the computer. */
	offline: boolean;
	/** True when the phone can ask the computer for a practice now. */
	canPractice: boolean;
	/** The "now" of the list and its texts. */
	now: number;
	/** Read again (pull to refresh, Try again). */
	refresh: () => void;
}

/** Reads the list when the tab gets focus, when the computer connects, when
 *  the app comes back, after each turn and when the session list changes.
 *  Lessons that run on this phone have their own list, from its own ledger. */
export function useDuePractice(): DuePractice {
	const macFetch = useMacFetch();
	const { state } = useConnection();
	const onPhone = state.status === "onPhone";
	const pairing = onPhone ? THIS_PHONE : "connection" in state ? state.connection.token : null;
	const connected = isReady(state);
	// The list lives in this module, so it outlives the screen. The count
	// draws the screen again after a good read.
	const [, redraw] = useReducer((n: number) => n + 1, 0);
	const [failed, setFailed] = useState<{ text: UserMessage; network: boolean } | null>(null);
	const [now, setNow] = useState(() => Date.now());
	const latest = useRef(0);
	const refresh = useCallback(() => {
		setNow(Date.now());
		if (!connected || pairing === null) return;
		const request = ++latest.current;
		readPracticeDue(macFetch).then(
			(steps) => {
				if (request !== latest.current) return;
				const updatedAt = Date.now();
				lastKnown = { pairing, steps, updatedAt };
				redraw();
				setNow(updatedAt);
				setFailed(null);
			},
			(e: unknown) => {
				if (request !== latest.current) return;
				setNow(Date.now());
				// fetch rejects with a TypeError when the network fails. The
				// connection monitor can learn it only at its next ping.
				setFailed({ text: describeError(e), network: e instanceof TypeError });
			},
		);
	}, [connected, pairing, macFetch]);
	useFocusEffect(refresh);
	useServerResync(refresh);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const newest = useRef(refresh);
	useEffect(() => {
		newest.current = refresh;
	}, [refresh]);
	const refreshSoon = () => {
		clearTimeout(timer.current);
		timer.current = setTimeout(() => newest.current(), EVENT_DELAY_MS);
	};
	useEffect(() => () => clearTimeout(timer.current), []);
	useServerEvent("turn-settled", refreshSoon);
	useServerEvent("chats-changed", refreshSoon);
	const known = lastKnown !== null && lastKnown.pairing === pairing ? lastKnown : null;
	const lost = state.status === "unreachable" || (connected && failed?.network === true);
	return {
		steps: known ? dueToday(known.steps, now) : [],
		updatedAt: known?.updatedAt ?? null,
		error: connected ? (failed?.text ?? null) : null,
		offline: lost,
		canPractice: connected && !lost,
		now,
		refresh,
	};
}
