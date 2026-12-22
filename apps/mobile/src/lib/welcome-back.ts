/**
 * The welcome back card on the phone (slice L5, docs/practice/PLAN.md 4.8):
 * the stored close of each lesson, and the time when the learner opened the
 * lesson. The rules are in @orbitutor/core/welcome-back.
 *
 * The phone keeps the close itself, so a close on the computer does not
 * close the card here. When the Keychain fails, the close holds until the
 * lesson opens again.
 */
import * as SecureStore from "expo-secure-store";
import { useEffect, useState } from "react";
import { AppState } from "react-native";

const OPTIONS: SecureStore.SecureStoreOptions = {
	keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};
const keyFor = (chatId: string) => `lh.welcomeBack.${chatId}`;

/** The `lastAt` of the closed card; null when none is stored. Never throws. */
export async function readClosed(chatId: string): Promise<number | null> {
	try {
		const value = Number.parseInt(
			(await SecureStore.getItemAsync(keyFor(chatId), OPTIONS)) ?? "",
			10,
		);
		return Number.isFinite(value) ? value : null;
	} catch {
		return null;
	}
}

/** Store a close. Never throws: the open screen keeps its own state. */
export async function storeClosed(chatId: string, lastAt: number): Promise<void> {
	try {
		await SecureStore.setItemAsync(keyFor(chatId), String(lastAt), OPTIONS);
	} catch {
		// The card stays closed on this screen.
	}
}

export interface Opening {
	/** Epoch ms of the open, or of the last return to the app. */
	now: number;
	closedAt: number | null;
}

/** Null until the stored close is known, so a closed card does not flash. */
export function useOpening(chatId: string): {
	opening: Opening | null;
	close: (lastAt: number) => void;
} {
	const [opening, setOpening] = useState<Opening | null>(null);
	useEffect(() => {
		let live = true;
		void readClosed(chatId).then((closedAt) => {
			if (live) setOpening((known) => known ?? { now: Date.now(), closedAt });
		});
		// The app can stay in the background for days with the lesson open.
		const sub = AppState.addEventListener("change", (state) => {
			if (state === "active") setOpening((known) => known && { ...known, now: Date.now() });
		});
		return () => {
			live = false;
			sub.remove();
		};
	}, [chatId]);
	const close = (lastAt: number) => {
		setOpening({ now: Date.now(), closedAt: lastAt });
		void storeClosed(chatId, lastAt);
	};
	return { opening, close };
}
