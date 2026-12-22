/**
 * Where lessons run: the cards of the first screen and of "Where lessons run"
 * in Settings. The mode in use has a check mark. A mode that this build does
 * not offer shows "Coming soon" and has no action.
 */
import { Pressable, StyleSheet, Text, View } from "react-native";

import { alpha, FONT, Icon, LABEL, TYPE, usePalette } from "@/components/ui";
import { SPACE } from "@/components/spacing";
import { MODES, type Flags, type ModeId } from "@/lib/feature-flags";

/** The learner-facing text of each mode. The developer section keeps the short MODES text. */
export const LEARNER_MODES: Record<ModeId, { title: string; detail: string }> = {
	macRemote: {
		title: "On your computer",
		detail: "Lessons run in OrbiTutor on your computer. Keep the desktop app open.",
	},
	onPhone: { title: "On this phone", detail: "Lessons run on this phone. No computer needed." },
	cloudHost: {
		title: "On your own server",
		detail: "Lessons run on your own server, so your computer can stay off.",
	},
};

export function ModeCards({
	inUse,
	flags,
	onChoose,
}: {
	inUse: ModeId;
	flags: Flags;
	onChoose: (mode: ModeId) => void;
}) {
	return MODES.map(({ id }) => {
		const { title, detail } = LEARNER_MODES[id];
		// A computer is always possible. No build has the own server yet (issue 13).
		const offered = id === "macRemote" || (id === "onPhone" && flags.onPhone);
		return (
			<ChoiceCard
				key={id}
				title={title}
				detail={detail}
				inUse={id === inUse}
				onPress={offered && id !== inUse ? () => onChoose(id) : undefined}
				testID={`mode-${id}`}
			/>
		);
	});
}

/** One choice. With no action it is the one in use, or it is not offered yet. */
export function ChoiceCard({
	title,
	detail,
	inUse = false,
	onPress,
	testID,
}: {
	title: string;
	detail: string;
	inUse?: boolean;
	onPress?: () => void;
	testID: string;
}) {
	const c = usePalette();
	const soon = !inUse && !onPress;
	return (
		<Pressable
			onPress={onPress}
			disabled={!onPress}
			testID={testID}
			accessibilityRole={onPress ? "button" : undefined}
			accessibilityLabel={
				inUse ? `${title}, in use` : soon ? `${title}, coming soon, not available` : title
			}
			accessibilityHint={onPress ? detail : undefined}
			style={({ pressed }) => [
				styles.card,
				inUse
					? { borderColor: c.primary, backgroundColor: alpha(c.primary, 0.08) }
					: soon
						? { borderColor: alpha(c.line, 0.7), borderStyle: "dashed" }
						: { borderColor: c.line, backgroundColor: c.panel, opacity: pressed ? 0.7 : 1 },
			]}
		>
			<View style={styles.text}>
				<View style={styles.titleRow}>
					<Text style={[styles.title, { color: soon ? c.muted : c.text }]}>{title}</Text>
					{soon ? <Text style={[LABEL, { color: c.accent }]}>Coming soon</Text> : null}
				</View>
				<Text style={[styles.detail, { color: alpha(c.muted, soon ? 0.8 : 1) }]}>{detail}</Text>
			</View>
			{inUse ? <Icon name="checkmark" size={14} color={c.text} /> : null}
			{onPress ? <Icon name="chevron.right" size={12} color={c.muted} /> : null}
		</Pressable>
	);
}

const styles = StyleSheet.create({
	card: {
		flexDirection: "row",
		alignItems: "center",
		gap: SPACE.md,
		borderWidth: 1,
		borderRadius: 12,
		padding: SPACE.md,
	},
	text: { flex: 1, gap: SPACE.xs },
	titleRow: {
		flexDirection: "row",
		alignItems: "baseline",
		justifyContent: "space-between",
		gap: SPACE.sm,
	},
	title: { ...TYPE.prose, fontFamily: FONT.prose },
	detail: { ...TYPE.xs, fontFamily: FONT.ui },
});
