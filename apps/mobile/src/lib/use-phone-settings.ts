/**
 * The settings and the models of the lessons on this phone (issue 12 E). The
 * record is the desktop's `UserSettings`, so sync (slice D) can share it.
 */
import { useCallback, useEffect, useReducer, useState } from "react";

import { phoneLessons } from "@/solo";
import type { ModelOption } from "@/solo/phone-models";

import { DEFAULT_THINKING_ORDER, type UserSettings } from "./shared";
import { describeError, userMessage, type UserMessage } from "./user-error";

export type { ModelOption };
type Level = (typeof DEFAULT_THINKING_ORDER)[number];

export const NOT_SAVED = userMessage(
	"The phone could not save this setting. Check the free space, and then try again.",
);
const listeners = new Set<() => void>();
/** A setting, a key or a sign-in changed: each open screen reads it again. */
export function settingsChanged() {
	for (const listener of listeners) listener();
}
function useChanges(listener: () => void) {
	useEffect(() => {
		listeners.add(listener);
		return () => void listeners.delete(listener);
	}, [listener]);
}

export function usePhoneSettings() {
	const [, read] = useReducer((n: number) => n + 1, 0);
	useChanges(read);
	const [error, setError] = useState<UserMessage | null>(null);
	const store = phoneLessons()?.store.settings;
	const settings: UserSettings = store?.readSettings() ?? { version: 1 };

	/** Saves one or more sections. False when the phone could not save them. */
	function save(sections: Partial<UserSettings>): boolean {
		setError(null);
		try {
			if (!store) throw new Error("no store");
			store.writeSettings({ ...store.readSettings(), version: 1, ...sections });
			settingsChanged();
			return true;
		} catch (e) {
			console.warn("the setting was not saved", e);
			setError(NOT_SAVED);
			return false;
		}
	}
	return { settings, save, error };
}

/** The models that the learner can choose. Null while the phone reads them. */
export function useModels() {
	const [state, setState] = useState<{ models: ModelOption[]; error: UserMessage | null } | null>(
		null,
	);
	const read = useCallback(() => {
		const list = phoneLessons()?.models.list() ?? Promise.reject(new Error("solo:store"));
		list.then(
			({ models, error }) => setState({ models, error: error ? describeError(error) : null }),
			(e: unknown) => setState({ models: [], error: describeError(e) }),
		);
	}, []);
	useEffect(read, [read]);
	useChanges(read);
	return { models: state?.models ?? null, error: state?.error ?? null, refresh: read };
}

/** The desktop's rule: the level stays when the new model has it, else the first default. */
export function levelOf(model: ModelOption | undefined, chosen?: string): Level | undefined {
	const levels = model?.levels ?? [];
	if (chosen && (!model || levels.includes(chosen))) return chosen as Level;
	return DEFAULT_THINKING_ORDER.find((l) => levels.includes(l));
}

export const findModel = (
	models: ModelOption[] | null,
	model: { provider: string; id: string } | undefined,
) => models?.find((m) => m.provider === model?.provider && m.id === model.id);
