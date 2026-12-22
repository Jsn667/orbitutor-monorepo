/**
 * The lines around the page window of the session transcript: "Loading
 * earlier messages", "Loading later messages" and the "↓ Latest" button.
 */
import { Pressable, StyleSheet, Text, View } from "react-native";

import { Icon, LABEL, Spinner, usePalette } from "./ui";
import { SPACE } from "./spacing";

/** "↓ Latest": over the transcript, above the composer (bug 2026-11-17). */
export function LatestButton({ onPress }: { onPress: () => void }) {
	const c = usePalette();
	return (
		<View pointerEvents="box-none" style={styles.latestRow}>
			<Pressable
				onPress={onPress}
				accessibilityRole="button"
				accessibilityLabel="Go to the latest message"
				hitSlop={SPACE.sm}
				testID="go-latest"
				style={({ pressed }) => [
					styles.latest,
					{ borderColor: c.line, backgroundColor: pressed ? c.hover : c.panel },
				]}
			>
				<Icon name="arrow.down" size={13} color={c.text} />
				<Text style={[LABEL, { color: c.text }]}>Latest</Text>
			</Pressable>
		</View>
	);
}

/**
 * The top of the page window: older rows are in the record but not drawn
 * yet. The next page comes in when the reader scrolls near it (D-014).
 */
export function EarlierLine({ shown }: { shown: boolean }) {
	const c = usePalette();
	// Always mounted, so the rows keep their child index for maintainVisibleContentPosition.
	if (!shown) return <View />;
	return (
		<View style={styles.earlier} testID="earlier-rows">
			<Spinner />
			<Text style={[LABEL, { color: c.muted }]}>Loading earlier messages</Text>
		</View>
	);
}

/**
 * The bottom of a window that a graph link opened (issue 08 slice C2):
 * later rows are in the record but not drawn yet. The next page comes in
 * when the reader scrolls near it.
 */
export function LaterLine() {
	const c = usePalette();
	return (
		<View style={styles.later} testID="later-rows">
			<Spinner />
			<Text style={[LABEL, { color: c.muted }]}>Loading later messages</Text>
		</View>
	);
}

const styles = StyleSheet.create({
	earlier: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "center",
		gap: SPACE.sm,
		paddingBottom: SPACE.md,
	},
	later: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "center",
		gap: SPACE.sm,
		paddingTop: SPACE.md,
	},
	latestRow: {
		position: "absolute",
		left: 0,
		right: 0,
		bottom: SPACE.sm,
		alignItems: "center",
	},
	latest: {
		flexDirection: "row",
		alignItems: "center",
		gap: SPACE.xs,
		borderWidth: 1,
		borderRadius: 999,
		paddingHorizontal: SPACE.md,
		minHeight: 32,
	},
});
