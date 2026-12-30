/**
 * Delete a session that runs on this phone (ADR 0005, slice S8). It has the
 * words and the choice of the desktop's dialog
 * (packages/ui/src/components/delete-session-dialog.tsx): one checkbox, off at
 * the start, for the graph. A refusal shows here, and the session stays in the
 * list. The session list reads itself again on `chats-changed`.
 */
import { useState } from "react";
import {
	Modal,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	useWindowDimensions,
	View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useMacFetch } from "@/lib/connection-context";
import { deleteSession } from "@/lib/sessions";
import type { ChatListItem } from "@/lib/shared";
import { describeError, type UserMessage } from "@/lib/user-error";
import { SPACE } from "./spacing";
import { Body, Button, ErrorText, FONT, Icon, TYPE, usePalette } from "./ui";

export const DELETE_BODY =
	"This removes the session from your lists. OrbiTutor keeps it on this phone for 30 days of use, and then erases it. You cannot restore it in this version. Everything it added to the graph stays unless you check below.";
export const TRACES_TITLE = "Also remove its graph traces";
export const TRACES_BODY =
	"This session’s topics, links, and events leave the graph too. Topics other sessions or imported notes also cover survive; topics only this session created are removed entirely.";

/** From this text scale (the accessibility sizes of iOS), the buttons are one above the other. */
const LARGE_TEXT = 1.5;

type Session = Pick<ChatListItem, "id" | "title">;

/** Give it `key={session.id}`: another session starts with no check and no error. */
export function DeleteSessionSheet({
	session,
	onClose,
}: {
	session: Session;
	onClose: () => void;
}) {
	const c = usePalette();
	const macFetch = useMacFetch();
	const { fontScale } = useWindowDimensions();
	const [traces, setTraces] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<UserMessage | null>(null);
	const close = () => {
		if (!busy) onClose();
	};
	const run = () => {
		setBusy(true);
		setError(null);
		deleteSession(macFetch, session.id, traces ? "delete-nodes" : "preserve-graph").then(
			onClose,
			(e: unknown) => {
				setBusy(false);
				setError(describeError(e));
			},
		);
	};
	return (
		<Modal visible transparent animationType="fade" onRequestClose={close}>
			<View style={styles.backdrop}>
				<Pressable
					style={StyleSheet.absoluteFill}
					onPress={close}
					accessibilityRole="button"
					accessibilityLabel="Cancel the delete"
					testID="delete-session-backdrop"
				/>
				<SafeAreaView edges={["top", "bottom"]} style={styles.area} pointerEvents="box-none">
					<View
						testID="delete-session-sheet"
						accessibilityViewIsModal
						style={[styles.card, { backgroundColor: c.panel, borderColor: c.line }]}
					>
						{/* With large text, the card scrolls and the buttons stay on the screen. */}
						<ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
							<Text style={[styles.heading, { color: c.danger }]} accessibilityRole="header">
								Delete session?
							</Text>
							<Text style={[styles.name, { color: c.text }]} testID="delete-session-name">
								{session.title}
							</Text>
							<Body muted testID="delete-session-body">
								{DELETE_BODY}
							</Body>
							<Pressable
								testID="delete-traces"
								accessibilityRole="checkbox"
								accessibilityLabel={`${TRACES_TITLE}. ${TRACES_BODY}`}
								accessibilityState={{ checked: traces, disabled: busy }}
								disabled={busy}
								onPress={() => setTraces((on) => !on)}
								style={({ pressed }) => [
									styles.traces,
									{ borderColor: c.line, backgroundColor: pressed ? c.hover : "transparent" },
								]}
							>
								<Icon
									name={traces ? "checkmark.square.fill" : "square"}
									size={20}
									color={traces ? c.danger : c.muted}
								/>
								<View style={styles.tracesText}>
									<Text style={[styles.name, { color: c.text }]}>{TRACES_TITLE}</Text>
									<Body muted>{TRACES_BODY}</Body>
								</View>
							</Pressable>
							{error ? <ErrorText testID="delete-session-error">{error}</ErrorText> : null}
						</ScrollView>
						<View
							style={[styles.buttons, fontScale > LARGE_TEXT && styles.stacked]}
							testID="delete-session-buttons"
						>
							<Button
								title="Cancel"
								kind="plain"
								onPress={close}
								disabled={busy}
								testID="delete-session-cancel"
							/>
							<Button
								title={busy ? "Deleting…" : error ? "Try again" : "Delete"}
								kind="danger"
								onPress={run}
								busy={busy}
								testID="delete-session-confirm"
							/>
						</View>
					</View>
				</SafeAreaView>
			</View>
		</Modal>
	);
}

const styles = StyleSheet.create({
	backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.35)" },
	area: { flex: 1, justifyContent: "flex-end", padding: SPACE.md },
	card: {
		flexShrink: 1,
		borderRadius: 14,
		borderWidth: StyleSheet.hairlineWidth,
		overflow: "hidden",
	},
	scroll: { flexGrow: 0, flexShrink: 1 },
	content: { padding: SPACE.lg, gap: SPACE.md },
	heading: { ...TYPE.lg, fontFamily: FONT.prose, fontWeight: "600" },
	name: { ...TYPE.base, fontFamily: FONT.prose, fontWeight: "600" },
	traces: {
		flexDirection: "row",
		gap: SPACE.md,
		padding: SPACE.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderRadius: 10,
	},
	tracesText: { flex: 1, gap: SPACE.xs },
	buttons: {
		flexDirection: "row",
		justifyContent: "flex-end",
		gap: SPACE.sm,
		paddingHorizontal: SPACE.lg,
		paddingBottom: SPACE.lg,
	},
	stacked: { flexDirection: "column" },
});
