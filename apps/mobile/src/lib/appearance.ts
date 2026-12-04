/**
 * Appearance (issue 12 E4): the desktop's settings, saved on this phone only
 * (D-027). The app reads them before the first screen, so no other theme shows
 * first.
 */
import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";
import { Appearance as SystemAppearance } from "react-native";

import {
	BUILTIN_THEMES,
	FACTORY_SETTINGS,
	sanitizeUserSettings,
	type AppearanceSettings,
	type Theme,
} from "./shared";

/** The desktop's names. No theme: the same as the iPhone. */
export type Appearance = Pick<AppearanceSettings, "theme"> &
	Required<Pick<AppearanceSettings, "proseFontSize" | "sessionNameSerif" | "compactSessionList">>;

/** The limits of the desktop's "Reading font size". */
export const READING_SIZE = { least: 12, most: 24 } as const;

const KEY = "lh.appearance.v1";
const OPTIONS: SecureStore.SecureStoreOptions = {
	keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

function clean(raw: unknown): Appearance {
	const saved = sanitizeUserSettings({ appearance: raw })?.appearance;
	const { proseFontSize, sessionNameSerif, compactSessionList } = {
		...FACTORY_SETTINGS.appearance,
		...saved,
	};
	return { theme: saved?.theme, proseFontSize, sessionNameSerif, compactSessionList };
}

function read(): Appearance {
	try {
		return clean(JSON.parse(SecureStore.getItem(KEY, OPTIONS) ?? "{}"));
	} catch {
		// Damaged or not readable: the standard look. The next save writes a good one.
		return clean({});
	}
}

let current: Appearance | null = null;
const listeners = new Set<() => void>();
const getAppearance = () => (current ??= read());

/** The chosen theme. Null: the same as the iPhone. */
export function chosenTheme({ theme }: Appearance): Theme | null {
	return BUILTIN_THEMES.find((t) => t.id === theme) ?? null;
}

/** The iOS parts (menus, the keyboard, the tab bar) follow the theme. */
function applyMode() {
	SystemAppearance.setColorScheme(chosenTheme(getAppearance())?.mode ?? "auto");
}

/** At the start of the app, before the first screen. */
export function startAppearance() {
	current = read();
	applyMode();
}

/** Saves first, then changes the look. It throws when the phone cannot save. */
export function saveAppearance(change: Partial<Appearance>) {
	const next = clean({ ...getAppearance(), ...change });
	SecureStore.setItem(KEY, JSON.stringify(next), OPTIONS);
	current = next;
	applyMode();
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function useAppearance(): Appearance {
	return useSyncExternalStore(subscribe, getAppearance, getAppearance);
}
