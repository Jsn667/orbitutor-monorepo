/**
 * Settings, "Where lessons run" (issue 12 C), and the paired computer (E4). A choice never deletes lessons
 * or the pairing. With no pairing, "On your computer" opens the pairing first.
 */
import { router, useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { Alert } from "react-native";

import { ModeCards } from "@/components/modes-section";
import { SettingRow } from "@/components/setting-controls";
import { statusText } from "@/components/tab-screen";
import { Button, ErrorText, Screen, Section } from "@/components/ui";
import { useConnection } from "@/lib/connection-context";
import { currentMode, type ModeId } from "@/lib/feature-flags";
import { useFlags } from "@/lib/flags-context";
import { CHOICE_NOT_SAVED, FORGET_FAILED, type UserMessage } from "@/lib/user-error";

export default function WhereLessonsRunScreen() {
	const { state: link, monitor } = useConnection();
	// Lessons on this phone need no computer. Its pairing stays, and shows again with it.
	const computer = "connection" in link ? link.connection : null;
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

	function confirmForget(name: string) {
		Alert.alert(
			"Forget this computer?",
			`This phone deletes its pairing with ${name}. To connect again, you must scan a new QR code. To remove this phone from the computer too, use "Phone Access…" on the computer.`,
			[
				{ text: "Cancel", style: "cancel" },
				{
					text: "Forget",
					style: "destructive",
					onPress: () => {
						setError(null);
						monitor.forget().catch((e: unknown) => {
							console.warn("the pairing was not deleted", e);
							setError(FORGET_FAILED);
						});
					},
				},
			],
		);
	}

	return (
		<Screen>
			<ModeCards inUse={currentMode(state)} flags={state.flags} onChoose={choose} />
			{computer ? (
				<Section title="Computer">
					<SettingRow label={computer.name} hint={statusText(link).label} />
					<Button
						title="Forget this computer"
						kind="danger"
						onPress={() => confirmForget(computer.name)}
						testID="forget"
					/>
				</Section>
			) : null}
			{error ? <ErrorText testID="choice-error">{error}</ErrorText> : null}
		</Screen>
	);
}
