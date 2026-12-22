/**
 * The page bodies of the phone's onboarding wizard (slice L8,
 * docs/practice/PLAN.md 4.10). Each page reuses a settings part: the pairing
 * panel of the pair screen, and the Dictation section of Settings. No page
 * stores, logs or shows a key: the Dictation section's key row does, as in
 * Settings (ADR 0001).
 */
import { useEffect, useState } from "react";
import { AppState, Linking, StyleSheet, View } from "react-native";

import type { PhoneOnboardingPage } from "@/lib/onboarding";
import { DICTATION_MESSAGES } from "@/lib/dictation";
import { useDictationSettings } from "@/lib/dictation-context";
import { userMessage, type UserMessage } from "@/lib/user-error";
import { DictationSection } from "./dictation-settings";
import { Logo } from "./logo";
import { PairingPanel } from "./pairing-panel";
import { SPACE } from "./spacing";
import { Body, Button, ErrorText } from "./ui";

/** Every user-facing line of the wizard, in one place. */
export const ONBOARDING_COPY = {
	step: (index: number, count: number) => `Step ${index + 1} of ${count}`,
	back: "Back",
	skip: "Skip",
	next: "Next",
	welcome: {
		title: "Welcome to OrbiTutor",
		lead: "OrbiTutor teaches you a topic step by step with an AI tutor. This setup pairs the phone with your computer and takes you to your first lesson.",
		later: "You can skip each step. You can change all of it later in Settings.",
	},
	phone: {
		title: "Pair with your computer",
		lead: "Your lessons run in OrbiTutor on your computer. The phone shows the same lessons, and you can answer on it.",
		needed: "Pair to continue, or skip this step.",
		paired: (name: string) => `This phone is paired with ${name}.`,
	},
	dictation: {
		title: "Dictation (optional)",
		lead: "Speak your answers instead of typing them. Choose where your speech becomes text.",
		allow: "Allow the microphone",
		openSettings: "Open Settings",
	},
	lesson: {
		title: "Start your first lesson",
		lead: "Type a topic that you want to learn. The tutor makes a plan and teaches it step by step.",
		start: "Start your first lesson",
		finish: "Finish setup",
	},
} as const;

export const MICROPHONE_ON = userMessage("Microphone access is on.");
export const NO_COMPUTER = userMessage(
	"Pair with a computer before your first lesson. The next screen shows how.",
);

export function pageCopy(page: PhoneOnboardingPage): { title: string; lead: string } {
	return ONBOARDING_COPY[page];
}

/** The microphone check of the dictation page: the iOS prompt, or the way to
 *  the iPhone settings after a refusal. */
function MicrophoneCheck() {
	const settings = useDictationSettings();
	const engine = settings?.onDevice;
	const [state, setState] = useState(() => engine?.microphone() ?? "denied");
	const [busy, setBusy] = useState(false);
	// Back from the iPhone settings: read the permission again.
	useEffect(() => {
		if (!engine) return;
		const sub = AppState.addEventListener("change", (next) => {
			if (next === "active") setState(engine.microphone());
		});
		return () => sub.remove();
	}, [engine]);
	if (!engine) return null;

	async function ask() {
		setBusy(true);
		try {
			setState((await engine!.requestMicrophone()) ? "granted" : "denied");
		} catch (e) {
			console.warn("the microphone permission was not asked", e);
			setState("denied");
		} finally {
			setBusy(false);
		}
	}

	if (state === "granted")
		return (
			<Body muted testID="onboarding-microphone-on">
				{MICROPHONE_ON}
			</Body>
		);
	if (state === "denied")
		return (
			<View style={styles.mic}>
				<ErrorText testID="onboarding-microphone-off">{DICTATION_MESSAGES.microphoneOff}</ErrorText>
				<Button
					title={ONBOARDING_COPY.dictation.openSettings}
					kind="plain"
					size="sm"
					onPress={() => void Linking.openSettings()}
					testID="onboarding-open-settings"
				/>
			</View>
		);
	return (
		<Button
			title={ONBOARDING_COPY.dictation.allow}
			kind="plain"
			busy={busy}
			onPress={() => void ask()}
			testID="onboarding-microphone"
		/>
	);
}

export function OnboardingPageBody({
	page,
	pairedWith,
	lessonsReady,
	onPaired,
	onPairingError,
}: {
	page: PhoneOnboardingPage;
	/** The name of the paired computer, or null. */
	pairedWith: string | null;
	/** A lesson can start: the phone is paired, or lessons run on this phone. */
	lessonsReady: boolean;
	onPaired: () => void;
	/** The pairing panel's message, for the wizard's footer. */
	onPairingError: (message: UserMessage | null) => void;
}) {
	switch (page) {
		case "welcome":
			return (
				<View style={styles.welcome} testID="onboarding-page-welcome">
					<Logo size={56} />
					<Body muted style={styles.center}>
						{ONBOARDING_COPY.welcome.later}
					</Body>
				</View>
			);
		case "phone":
			return (
				<View style={styles.page} testID="onboarding-page-phone">
					{pairedWith !== null ? (
						<Body testID="onboarding-paired">{ONBOARDING_COPY.phone.paired(pairedWith)}</Body>
					) : (
						<PairingPanel onPaired={onPaired} onError={onPairingError} />
					)}
				</View>
			);
		case "dictation":
			return (
				<View style={styles.page} testID="onboarding-page-dictation">
					<DictationSection />
					<MicrophoneCheck />
				</View>
			);
		case "lesson":
			return (
				<View style={styles.page} testID="onboarding-page-lesson">
					{lessonsReady ? null : <LessonWarning text={NO_COMPUTER} />}
				</View>
			);
	}
}

function LessonWarning({ text }: { text: UserMessage }) {
	return <ErrorText testID="onboarding-no-computer">{text}</ErrorText>;
}

const styles = StyleSheet.create({
	welcome: { alignItems: "center", gap: SPACE.md, paddingVertical: SPACE.lg },
	center: { textAlign: "center" },
	page: { gap: SPACE.md },
	mic: { gap: SPACE.sm, alignItems: "flex-start" },
});
