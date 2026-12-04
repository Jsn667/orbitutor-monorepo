/**
 * The "Where lessons run" section of Settings (issue 24 part A). Every
 * learner sees it. The mode in use shows "In use". A mode that is not built
 * yet shows "Coming soon" and has no action. The developer switches for the
 * flags stay in the developer section.
 */
import { StyleSheet, Text, View } from "react-native";

import { alpha, FONT, Icon, LABEL, Section, TYPE, usePalette } from "@/components/ui";
import { SPACE } from "@/components/spacing";
import { MODES, type ModeId } from "@/lib/feature-flags";

/** The learner-facing text of each mode. The developer section keeps the short MODES text. */
const LEARNER_TEXT: Record<ModeId, string> = {
	macRemote: "Lessons run in OrbiTutor on your computer. Keep the desktop app open.",
	onPhone: "Lessons run on this phone, with Sign in with ChatGPT. No computer needed.",
	cloudHost: "Lessons run on your own server, so your computer can stay off.",
};

export function ModesSection({ inUse }: { inUse: ModeId }) {
	return (
		<Section
			title="Where lessons run"
			hint={
				inUse === "macRemote"
					? "This beta runs lessons on your computer. The other ways are on the way."
					: undefined
			}
			testID="modes-section"
		>
			{MODES.map((mode) => (
				<ModeRow key={mode.id} id={mode.id} title={mode.title} inUse={mode.id === inUse} />
			))}
		</Section>
	);
}

function ModeRow({ id, title, inUse }: { id: ModeId; title: string; inUse: boolean }) {
	const c = usePalette();
	return (
		<View
			style={[
				styles.card,
				inUse
					? { borderColor: c.primary, backgroundColor: alpha(c.primary, 0.08) }
					: { borderColor: alpha(c.line, 0.7), borderStyle: "dashed" },
			]}
			testID={`mode-${id}`}
			accessible
			accessibilityLabel={`${title}, ${inUse ? "in use" : "coming soon, not available"}`}
		>
			<View style={styles.text}>
				<View style={styles.titleRow}>
					<Text style={[styles.title, { color: inUse ? c.text : c.muted }]}>{title}</Text>
					{inUse ? null : <Text style={[LABEL, { color: c.accent }]}>Coming soon</Text>}
				</View>
				<Text style={[styles.detail, { color: alpha(c.muted, inUse ? 1 : 0.8) }]}>
					{LEARNER_TEXT[id]}
				</Text>
			</View>
			{inUse ? <Icon name="checkmark" size={14} color={c.text} /> : null}
		</View>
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
