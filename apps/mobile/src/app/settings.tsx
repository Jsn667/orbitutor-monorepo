/**
 * Settings: where lessons run (issue 12 C), and the desktop's sections in its
 * order (issue 12 E). A paired computer has its own Providers, Agent and Graph
 * settings, so they show only while lessons run on this phone.
 */
import { Stack, router } from "expo-router";

import { DictationSection } from "@/components/dictation-settings";
import { LEARNER_MODES } from "@/components/modes-section";
import { SettingRow } from "@/components/setting-controls";
import { Button, Screen, Section } from "@/components/ui";
import { useMode } from "@/lib/flags-context";

const SETTINGS = [
	{ route: "/providers", label: "Providers", icon: "key", onPhone: true },
	{ route: "/agent", label: "Agent", icon: "cpu", onPhone: true },
	{ route: "/appearance", label: "Appearance", icon: "paintpalette", onPhone: false },
	{
		route: "/graph-settings",
		label: "Graph",
		icon: "point.3.connected.trianglepath.dotted",
		onPhone: true,
	},
	{ route: "/general", label: "General", icon: "gearshape", onPhone: false },
] as const;

export default function SettingsScreen() {
	const mode = useMode();
	const onPhone = mode === "onPhone";
	return (
		<Screen>
			{/* As on the desktop: "Run setup again" in the header of Settings (slice L8). */}
			<Stack.Screen
				options={{
					headerRight: () => (
						<Button
							title="Run setup again"
							kind="plain"
							size="sm"
							onPress={() => router.push("/onboarding?again=1")}
							testID="settings-run-setup"
						/>
					),
				}}
			/>
			<Section title="Where lessons run" first testID="modes-section">
				<SettingRow
					label={LEARNER_MODES[mode].title}
					onPress={() => router.push("/where-lessons-run")}
					testID="where-lessons-run"
				/>
			</Section>
			<Section title="Settings">
				{SETTINGS.filter((item) => onPhone || !item.onPhone).map((item) => (
					<SettingRow
						key={item.route}
						label={item.label}
						icon={item.icon}
						onPress={() => router.push(item.route)}
						testID={`settings${item.route.replace("/", "-")}`}
					/>
				))}
			</Section>
			{onPhone ? null : <DictationSection />}
		</Screen>
	);
}
