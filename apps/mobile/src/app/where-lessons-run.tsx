/**
 * Settings, "Where lessons run" (issue 12 C). A choice never deletes lessons
 * or the pairing. With no pairing, "On your computer" opens the pairing first.
 */
import { router, useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";

import { ModeCards } from "@/components/modes-section";
import { ErrorText, Screen } from "@/components/ui";
import { useConnection } from "@/lib/connection-context";
import { currentMode, type ModeId } from "@/lib/feature-flags";
import { useFlags } from "@/lib/flags-context";
import { CHOICE_NOT_SAVED, type UserMessage } from "@/lib/user-error";

export default function WhereLessonsRunScreen() {
	const { monitor } = useConnection();
	const { state, store } = useFlags();
	const [error, setError] = useState<UserMessage | null>(null);

	/** The learner went to the pairing to choose the computer. */
	const pairing = useRef(false);

	const save = useCallback(
		(mode: ModeId) => {
			setError(null);
			store.choose(mode).catch((e: unknown) => {
				console.warn("the choice was not saved", e);
				setError(CHOICE_NOT_SAVED);
			});
		},
		[store],
	);

	// Back from the pairing: the lessons move only when it worked.
	useFocusEffect(
		useCallback(() => {
			if (pairing.current && monitor.state().status !== "unpaired") save("macRemote");
			pairing.current = false;
		}, [monitor, save]),
	);

	function choose(mode: ModeId) {
		if (mode === "macRemote" && monitor.state().status === "unpaired") {
			pairing.current = true;
			router.push("/pair");
		} else save(mode);
	}

	return (
		<Screen>
			<ModeCards inUse={currentMode(state)} flags={state.flags} onChoose={choose} />
			{error ? <ErrorText testID="choice-error">{error}</ErrorText> : null}
		</Screen>
	);
}
