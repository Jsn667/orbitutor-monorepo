/**
 * Settings, "General" (issue 12 E4): the version and the release notes. Tap the
 * version 7 times to open the hidden developer sections (feature flags, and the
 * performance panel of issue 21) on this phone. Development builds always show them.
 */
import Constants from "expo-constants";
import { useRef, useState } from "react";
import { Pressable, StyleSheet, Switch, Text, View } from "react-native";

import { PerfSection } from "@/components/perf-panel";
import { SettingRow } from "@/components/setting-controls";
import { SPACE } from "@/components/spacing";
import {
	alpha,
	Body,
	Button,
	ErrorText,
	FONT,
	Screen,
	Section,
	TYPE,
	usePalette,
} from "@/components/ui";
import { MODES } from "@/lib/feature-flags";
import { useFlags } from "@/lib/flags-context";
import { openLink } from "@/lib/open-link";
import { describeError, type UserMessage } from "@/lib/user-error";

const UNLOCK_TAPS = 7;
const RELEASE_NOTES = "https://github.com/cnovelles/orbitutor-mobile/releases";

function DeveloperSection() {
	const c = usePalette();
	const { state, store } = useFlags();
	const [error, setError] = useState<UserMessage | null>(null);

	async function run(action: () => Promise<void>) {
		setError(null);
		try {
			await action();
		} catch (e) {
			setError(describeError(e));
		}
	}

	return (
		<Section
			title="Developer: modes"
			hint="Turn modes on or off on this phone only. A mode that is not built yet has no effect. Your lessons and data stay on this phone when you turn a mode off."
		>
			{MODES.map((mode) => (
				<View key={mode.id} style={styles.switchRow}>
					<View style={styles.switchText}>
						<Body>{mode.title}</Body>
						<Text style={[styles.hint, { color: alpha(c.muted, 0.7) }]}>{mode.detail}</Text>
					</View>
					<Switch
						testID={`flag-${mode.id}`}
						accessibilityLabel={mode.title}
						value={state.flags[mode.id]}
						trackColor={{ true: c.accent }}
						onValueChange={(value) => void run(() => store.set(mode.id, value))}
					/>
				</View>
			))}
			{error ? <ErrorText testID="flags-error">{error}</ErrorText> : null}
			<Button
				title="Use the build defaults"
				kind="plain"
				size="sm"
				onPress={() => void run(() => store.reset())}
				testID="flags-reset"
			/>
		</Section>
	);
}

export default function GeneralScreen() {
	const { state, store } = useFlags();
	const taps = useRef(0);
	const version = Constants.expoConfig?.version ?? "unknown";
	const build = Constants.expoConfig?.ios?.buildNumber;
	const showDeveloper = __DEV__ || state.developer;

	function tapVersion() {
		taps.current += 1;
		if (taps.current >= UNLOCK_TAPS && !state.developer)
			store.unlockDeveloper().catch((e: unknown) => console.warn("developer unlock failed", e));
	}

	return (
		<Screen>
			<Pressable onPress={tapVersion} testID="version" accessibilityRole="text">
				<SettingRow
					label={`Version ${version}${build ? ` (${build})` : ""}`}
					hint="The App Store updates OrbiTutor."
				/>
			</Pressable>
			<SettingRow
				label="Release notes"
				onPress={() => openLink(RELEASE_NOTES)}
				testID="release-notes"
			/>
			{showDeveloper ? <DeveloperSection /> : null}
			{showDeveloper ? <PerfSection /> : null}
		</Screen>
	);
}

const styles = StyleSheet.create({
	hint: { ...TYPE.xs, fontFamily: FONT.ui },
	switchRow: { flexDirection: "row", alignItems: "center", gap: SPACE.lg },
	switchText: { flex: 1, gap: SPACE.xs },
});
