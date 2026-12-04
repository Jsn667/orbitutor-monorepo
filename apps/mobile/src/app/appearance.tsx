/** Settings, "Appearance" (issue 12 E4): the desktop's settings, for this phone only (D-027). */
import { useState } from "react";
import { Pressable, StyleSheet, Text, useColorScheme, View } from "react-native";

import { PickSheet, SettingRow, SwitchRow } from "@/components/setting-controls";
import { SPACE } from "@/components/spacing";
import { ErrorText, FONT, Icon, Screen, Section, TYPE, usePalette } from "@/components/ui";
import {
	chosenTheme,
	READING_SIZE,
	saveAppearance,
	useAppearance,
	type Appearance,
} from "@/lib/appearance";
import { PALETTES, paletteOf, type Palette } from "@/lib/palette";
import { BUILTIN_THEMES } from "@/lib/shared";
import { SETTING_NOT_SAVED, type UserMessage } from "@/lib/user-error";

/** The themes with a card. "All themes" has the others too. */
const CARDS = ["default", "orbitutor-light", "classic", "catppuccin-mocha", "gruvbox-dark"];
const themeName = (id: string) => BUILTIN_THEMES.find((t) => t.id === id)!.name;

function ThemeCard({
	name,
	look,
	selected,
	onPress,
	testID,
}: {
	name: string;
	/** The colors of the sample: those of the theme, not of the screen. */
	look: Palette;
	selected: boolean;
	onPress: () => void;
	testID: string;
}) {
	const c = usePalette();
	return (
		<Pressable
			onPress={onPress}
			accessibilityRole="button"
			accessibilityLabel={name}
			accessibilityState={{ selected }}
			testID={testID}
			style={[styles.card, { borderColor: selected ? c.primary : c.line }]}
		>
			<View style={[styles.sample, { backgroundColor: look.bg, borderColor: look.line }]}>
				<Text style={[styles.sampleText, { color: look.accent }]}>Aa ai</Text>
			</View>
			<View style={styles.name}>
				{selected ? <Icon name="checkmark" size={12} color={c.text} /> : null}
				<Text style={[styles.nameText, { color: c.text }]} numberOfLines={1}>
					{name}
				</Text>
			</View>
		</Pressable>
	);
}

function StepButton({
	icon,
	label,
	disabled,
	onPress,
	testID,
}: {
	icon: "minus" | "plus";
	label: string;
	disabled: boolean;
	onPress: () => void;
	testID: string;
}) {
	const c = usePalette();
	return (
		<Pressable
			onPress={onPress}
			disabled={disabled}
			accessibilityRole="button"
			accessibilityLabel={label}
			testID={testID}
			style={[styles.step, { borderColor: c.line, opacity: disabled ? 0.4 : 1 }]}
		>
			<Icon name={icon} size={14} color={c.text} />
		</Pressable>
	);
}

export default function AppearanceScreen() {
	const look = useAppearance();
	const scheme = useColorScheme() === "dark" ? "dark" : "light";
	const [all, setAll] = useState(false);
	const [error, setError] = useState<UserMessage | null>(null);
	const theme = chosenTheme(look);
	const size = look.proseFontSize;

	function save(change: Partial<Appearance>) {
		try {
			saveAppearance(change);
			setError(null);
		} catch (e) {
			console.warn("the appearance was not saved", e);
			setError(SETTING_NOT_SAVED);
		}
	}

	return (
		<Screen>
			<Section title="Theme" first>
				<View style={styles.cards}>
					<ThemeCard
						name="Same as iPhone"
						look={PALETTES[scheme]}
						selected={!theme}
						onPress={() => save({ theme: undefined })}
						testID="theme-iphone"
					/>
					{CARDS.map((id) => (
						<ThemeCard
							key={id}
							name={themeName(id)}
							look={paletteOf(id)}
							selected={theme?.id === id}
							onPress={() => save({ theme: id })}
							testID={`theme-${id}`}
						/>
					))}
				</View>
				<SettingRow
					label="All themes"
					value={theme && !CARDS.includes(theme.id) ? theme.name : String(BUILTIN_THEMES.length)}
					onPress={() => setAll(true)}
					testID="all-themes"
				/>
			</Section>
			<SettingRow label="Reading font size" hint={`${size}px`}>
				<StepButton
					icon="minus"
					label="Smaller reading font"
					disabled={size <= READING_SIZE.least}
					onPress={() => save({ proseFontSize: size - 1 })}
					testID="reading-smaller"
				/>
				<StepButton
					icon="plus"
					label="Larger reading font"
					disabled={size >= READING_SIZE.most}
					onPress={() => save({ proseFontSize: size + 1 })}
					testID="reading-larger"
				/>
			</SettingRow>
			<SwitchRow
				label="Session names in serif"
				value={look.sessionNameSerif}
				onChange={(sessionNameSerif) => save({ sessionNameSerif })}
				testID="session-serif"
			/>
			<SwitchRow
				label="Compact session list"
				value={look.compactSessionList}
				onChange={(compactSessionList) => save({ compactSessionList })}
				testID="compact-list"
			/>
			{error ? <ErrorText testID="settings-error">{error}</ErrorText> : null}
			{all ? (
				<PickSheet
					title="All themes"
					items={BUILTIN_THEMES}
					keyOf={(t) => t.id}
					textOf={(t) => ({
						name: t.name,
						detail: t.id === theme?.id ? `${t.mode} · in use` : t.mode,
					})}
					onPick={(t) => {
						setAll(false);
						save({ theme: t.id });
					}}
					onClose={() => setAll(false)}
					placeholder="Search themes…"
					empty="No themes match."
					testID="themes"
				/>
			) : null}
		</Screen>
	);
}

const styles = StyleSheet.create({
	cards: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
	card: {
		flexBasis: "45%",
		flexGrow: 1,
		borderWidth: 1,
		borderRadius: 12,
		padding: SPACE.sm,
		gap: SPACE.sm,
	},
	sample: { borderWidth: 1, borderRadius: 8, padding: SPACE.sm },
	sampleText: { ...TYPE.lg, fontFamily: FONT.prose, fontWeight: "600" },
	name: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
	nameText: { ...TYPE.base, fontFamily: FONT.prose, flexShrink: 1 },
	step: {
		width: 44,
		height: 44,
		borderWidth: 1,
		borderRadius: 10,
		alignItems: "center",
		justifyContent: "center",
	},
});
