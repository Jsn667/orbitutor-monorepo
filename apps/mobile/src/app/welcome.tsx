/**
 * The first screen (issue 12 C): pair with a computer, or use the app without
 * one. Nothing is saved for "Pair with a computer" before the pairing works.
 */
import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { Logo } from "@/components/logo";
import { ChoiceCard } from "@/components/modes-section";
import { SPACE } from "@/components/spacing";
import {
	Body,
	ErrorBanner,
	ErrorText,
	FONT,
	Screen,
	Title,
	TYPE,
	usePalette,
} from "@/components/ui";
import { useConnection } from "@/lib/connection-context";
import { useFlags } from "@/lib/flags-context";
import { CHOICE_NOT_SAVED, type UserMessage } from "@/lib/user-error";

export default function WelcomeScreen() {
	const c = usePalette();
	const { state } = useConnection();
	const { store } = useFlags();
	const [error, setError] = useState<UserMessage | null>(null);
	const removed = state.status === "unpaired" ? state.message : undefined;

	function usePhone() {
		setError(null);
		// The root layout then shows the home screen.
		store.choose("onPhone").catch((e: unknown) => {
			console.warn("the choice was not saved", e);
			setError(CHOICE_NOT_SAVED);
		});
	}

	return (
		<Screen>
			<View style={styles.top}>
				<Logo size={56} />
				<Title>Welcome to OrbiTutor</Title>
				<Body muted style={styles.center}>
					Where do you want your lessons to run?
				</Body>
			</View>
			{removed ? <ErrorBanner testID="removed-message" text={removed} /> : null}
			<ChoiceCard
				title="Pair with a computer"
				detail="You see the same lessons on both."
				onPress={() => router.push("/pair")}
				testID="choose-computer"
			/>
			<ChoiceCard
				title="Use without a computer"
				detail="Connect a subscription or add an API key."
				onPress={usePhone}
				testID="choose-phone"
			/>
			{error ? <ErrorText testID="choice-error">{error}</ErrorText> : null}
			<Text style={[styles.note, { color: c.muted }]}>
				You can change this at any time in Settings.
			</Text>
		</Screen>
	);
}

const styles = StyleSheet.create({
	top: { alignItems: "center", gap: SPACE.sm, paddingVertical: SPACE.lg },
	center: { textAlign: "center" },
	note: { ...TYPE.xs, fontFamily: FONT.ui, textAlign: "center" },
});
