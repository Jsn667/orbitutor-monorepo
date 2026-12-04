// Polyfills first: the shared OrbiTutor code expects these web APIs.
import "@/shims/polyfills";

import { Stack, router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState } from "react";
import { LogBox } from "react-native";

import { useStackOptions } from "@/components/stack-options";
import { Loading } from "@/components/ui";
import { startAppearance } from "@/lib/appearance";
import { ConnectionProvider, useConnection } from "@/lib/connection-context";
import { DictationProvider } from "@/lib/dictation-context";
import { FlagsProvider, useFlags } from "@/lib/flags-context";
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
	if (status === "loading") return <Loading />;
	const paired = status !== "unpaired";
	// Lessons without a computer are not for learners before sync works (issue 12 D):
	// with the flag off, an unpaired phone opens on the pairing, as before.
	const choice = flags.flags.onPhone;
	return (
		<Stack screenOptions={options}>
			<Stack.Protected guard={paired} redirectTo={choice ? "/welcome" : "/pair"}>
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
			<Stack.Protected guard={!paired && choice}>
				<Stack.Screen name="welcome" options={{ title: "", headerShadowVisible: false }} />
			</Stack.Protected>
			{/* Settings opens the pairing too, while lessons run on this phone. */}
			<Stack.Protected guard={!paired || status === "onPhone"}>
				<Stack.Screen name="pair" options={{ title: "Pair with your computer" }} />
			</Stack.Protected>
		</Stack>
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
						<StatusBar style="auto" />
						<RootStack />
					</DictationProvider>
				</ServerEventsProvider>
			</ConnectionProvider>
		</FlagsProvider>
	);
}
