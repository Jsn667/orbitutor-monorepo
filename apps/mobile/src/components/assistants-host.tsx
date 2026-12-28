/**
 * Keeps the assistants alive while lessons run on this phone (issue 12 F1):
 * the hidden page that they use, and the state of the app. iOS stops the app
 * in the background, so the assistants with no end start again on the return.
 */
import { useEffect } from "react";
import { AppState } from "react-native";

import { hiddenPages } from "@/lib/hidden-pages";
import { phoneLessons } from "@/solo";

import { HiddenPageHost } from "./hidden-page";

export function AssistantsHost() {
	useEffect(() => {
		const assistants = phoneLessons()?.assistants;
		if (!assistants) return;
		if (AppState.currentState !== "background") assistants.resume();
		const sub = AppState.addEventListener("change", (state) => {
			if (state === "active") {
				hiddenPages.resume();
				assistants.resume();
			} else if (state === "background") {
				hiddenPages.pause();
				assistants.pause();
			}
		});
		return () => {
			sub.remove();
			assistants.pause();
		};
	}, []);
	return <HiddenPageHost />;
}
