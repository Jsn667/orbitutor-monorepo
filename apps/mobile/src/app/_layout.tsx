// Polyfills first: the shared OrbiTutor code expects these web APIs.
import "@/shims/polyfills";

import { Stack, router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState } from "react";
import { LogBox } from "react-native";

import { AssistantsHost } from "@/components/assistants-host";
import { useStackOptions } from "@/components/stack-options";
import { Loading } from "@/components/ui";
import { startAppearance } from "@/lib/appearance";
import { ConnectionProvider, useConnection } from "@/lib/connection-context";
import { DictationProvider } from "@/lib/dictation-context";
import { FlagsProvider, useFlags } from "@/lib/flags-context";
import { needsSkipAll, phoneOnboardingDue } from "@/lib/onboarding";
import { OnboardingProvider, useOnboarding } from "@/lib/onboarding-context";
import { ServerEventsProvider } from "@/lib/server-events-context";
import { phoneLessons } from "@/solo";

// Dev builds only: hide a known React Native warning that needs no action
// (it comes after a native-driven animation stops listening). Any warning
// shows a toast at the bottom of the screen for some seconds. On a small
// iPhone (SE) it covers the dock's "Send answer", so taps fail. The fork's
// require cycles are hidden in metro.config.js, because they come before
// this file runs.
LogBox.ignoreLogs(["Sending `onAnimatedValueUpdate` with no listeners registered."]);

function RootStack() {
	const { state } = useConnection();
	const options = useStackOptions();
	const flags = useFlags().state;
	const { snapshot: onboarding, store: onboardingStore } = useOnboarding();
	// Lessons moved to this phone, and it has no model yet: set one up now.
	// The pairing can be read before the learner's choice: wait for both.
	const status = flags.ready ? state.status : "loading";
	const before = useRef(status);
	useEffect(() => {
		const moved = before.current !== "loading" && before.current !== status;
		before.current = status;
		if (!moved || status !== "onPhone") return;
		phoneLessons()
			?.models.connected()
			.then(
				(connected) => connected || router.push("/setup-models"),
				(e: unknown) => console.warn("the connections were not read", e),
			);
	}, [status]);
	// Whether the phone was set up (paired, or a choice of where lessons run)
	// when this app start read its state. Kept for the whole run: a phone that
	// loses its computer later is not at its first start (slice L8, D-029).
	const ready = status !== "loading" && onboarding.loaded;
	const setUpNow = status !== "unpaired" || flags.chosen !== null;
	const [savedAtStart, setSavedAtStart] = useState<boolean | null>(null);
	if (ready && savedAtStart === null) setSavedAtStart(setUpNow);
	const setUpAtStart = savedAtStart ?? (ready && setUpNow);
	const skipAll = ready && needsSkipAll(onboarding, { setUp: setUpAtStart });
	useEffect(() => {
		// A phone that was set up before the wizard existed: each page "skipped",
		// so the next app start after "Forget this computer" is no first start.
		if (skipAll) void onboardingStore.skipAll();
	}, [skipAll, onboardingStore]);
	if (!ready) return <Loading />;
	const paired = status !== "unpaired";
	// Lessons without a computer are not for learners before sync works (issue 12 D):
	// with the flag off, an unpaired phone opens on the pairing, as before.
	const choice = flags.flags.onPhone;
	// The onboarding wizard (slice L8) at the first start, and until each page
	// has a status.
	const due = phoneOnboardingDue(onboarding, { setUp: setUpAtStart || setUpNow });
	const firstScreen = due ? "/onboarding" : choice ? "/welcome" : "/pair";
	return (
		<>
			{status === "onPhone" ? <AssistantsHost /> : null}
			<Stack screenOptions={options}>
				<Stack.Protected guard={paired && !due} redirectTo={firstScreen}>
					{/* The tab bar; each tab has its own Stack and header. */}
					<Stack.Screen name="(tabs)" options={{ headerShown: false, title: "OrbiTutor" }} />
					<Stack.Screen name="settings" options={{ title: "Settings" }} />
					<Stack.Screen name="where-lessons-run" options={{ title: "Where lessons run" }} />
					<Stack.Screen name="setup-models" options={{ title: "Set up your models" }} />
					<Stack.Screen name="providers" options={{ title: "Providers" }} />
					<Stack.Screen name="agent" options={{ title: "Agent" }} />
					<Stack.Screen name="appearance" options={{ title: "Appearance" }} />
					<Stack.Screen name="general" options={{ title: "General" }} />
					<Stack.Screen name="graph-settings" options={{ title: "Graph" }} />
					<Stack.Screen name="new-session" options={{ title: "New session" }} />
					<Stack.Screen name="session/[id]" options={{ title: "Session" }} />
				</Stack.Protected>
				<Stack.Protected guard={!paired && choice && !due}>
					<Stack.Screen name="welcome" options={{ title: "", headerShadowVisible: false }} />
				</Stack.Protected>
				{/* Settings opens the pairing too, while lessons run on this phone. */}
				<Stack.Protected guard={(!paired && !due) || status === "onPhone"}>
					<Stack.Screen name="pair" options={{ title: "Pair with your computer" }} />
				</Stack.Protected>
				{/* Not protected: the first run ends on it, and Settings opens it again. */}
				<Stack.Screen name="onboarding" options={{ headerShown: false, gestureEnabled: false }} />
			</Stack>
		</>
	);
}

export default function RootLayout() {
	// Before the first screen, so no other theme shows first.
	useState(startAppearance);
	return (
		<FlagsProvider>
			<ConnectionProvider>
				<ServerEventsProvider>
					<DictationProvider>
						<OnboardingProvider>
							<StatusBar style="auto" />
							<RootStack />
						</OnboardingProvider>
					</DictationProvider>
				</ServerEventsProvider>
			</ConnectionProvider>
		</FlagsProvider>
	);
}
