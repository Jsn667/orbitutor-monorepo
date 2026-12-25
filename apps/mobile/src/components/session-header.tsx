/**
 * The header of a session screen: the title with the phase, and the Plan chip.
 */
import { Pressable, StyleSheet, Text, View } from "react-native";

import { PHASE_LABEL } from "@/lib/plan";
import type { Phase3 } from "@/lib/shared";
import { SPACE } from "./spacing";
import { alpha, Icon, LABEL, usePalette, useSessionNameFont } from "./ui";

/**
 * The navigation bar is 44 points high. The two lines of the title are 37
 * points at the standard text size, so larger text runs into the status bar.
 */
const HEADER_TEXT_LIMIT = 1.15;

/**
 * The header title: the session title and the phase under it (the desktop
 * PhaseChip). A practice session has no phases: the desktop shows a quiet
 * "Practice" tag with a dumbbell instead.
 */
export function HeaderTitle({
	title,
	phase,
	practice,
}: {
	title: string;
	phase: Phase3;
	practice: boolean;
}) {
	const c = usePalette();
	const nameFont = useSessionNameFont();
	return (
		<View style={styles.headerTitle}>
			<Text
				style={[styles.headerName, nameFont, { color: c.text }]}
				numberOfLines={1}
				maxFontSizeMultiplier={HEADER_TEXT_LIMIT}
				testID="session-title"
			>
				{title}
			</Text>
			{practice ? (
				<View style={styles.practiceTag}>
					<Icon name="dumbbell" size={11} color={c.muted} />
					<Text
						style={[LABEL, { color: c.muted }]}
						maxFontSizeMultiplier={HEADER_TEXT_LIMIT}
						testID="session-phase"
					>
						PRACTICE
					</Text>
				</View>
			) : (
				<Text
					style={[LABEL, { color: c.muted }]}
					maxFontSizeMultiplier={HEADER_TEXT_LIMIT}
					testID="session-phase"
				>
					{PHASE_LABEL[phase].toUpperCase()}
				</Text>
			)}
		</View>
	);
}

/** The desktop's Plan chip: a pill with the waypoints mark and PLAN. */
export function PlanChip({ onPress }: { onPress: () => void }) {
	const c = usePalette();
	return (
		<Pressable
			onPress={onPress}
			accessibilityRole="button"
			accessibilityLabel="Open the lesson plan"
			hitSlop={SPACE.sm}
			testID="open-plan"
			style={({ pressed }) => [
				styles.planChip,
				{ borderColor: alpha(c.line, 0.8), backgroundColor: pressed ? c.hover : "transparent" },
			]}
		>
			<Icon name="point.topleft.down.to.point.bottomright.curvepath" size={13} color={c.text} />
			<Text style={[LABEL, { color: c.muted }]} maxFontSizeMultiplier={HEADER_TEXT_LIMIT}>
				Plan
			</Text>
		</Pressable>
	);
}

const styles = StyleSheet.create({
	headerTitle: { alignItems: "center", maxWidth: 200 },
	practiceTag: { flexDirection: "row", alignItems: "center", gap: SPACE.xs },
	/** Header A (user decision 2026-11-15): the title font at 17 pt in the bar. */
	headerName: { fontSize: 17, lineHeight: 22 },
	planChip: {
		flexDirection: "row",
		alignItems: "center",
		gap: SPACE.xs,
		borderWidth: 1,
		borderRadius: 999,
		paddingHorizontal: SPACE.sm,
		minHeight: 24,
	},
});
