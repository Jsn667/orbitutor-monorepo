/**
 * The welcome back card (slice L5, docs/practice/PLAN.md 4.8): after a gap
 * of 2 or more days, it shows the last step, the next step, links into the
 * chat and "Warm me up". It sits over the transcript, not in it, because a
 * lesson opens at its end. It makes no model call.
 *
 * Practice runs on the computer only: a lesson that runs on this phone
 * shows the card with no "Warm me up".
 *
 * With large text, the card has a height limit, so that the lesson text
 * shows below it. Its title and the close button stay, the rest scrolls, and
 * the actions come first.
 */
import { router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import {
	Keyboard,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	useWindowDimensions,
	View,
} from "react-native";

import { useOptionalMacFetch } from "@/lib/connection-context";
import { useMode } from "@/lib/flags-context";
import {
	WARM_UP_MAX_PROBLEMS,
	lastChatTarget,
	stepChatTarget,
	welcomeBack,
	type ChatKind,
	type PlanTree,
	type WelcomeBack,
} from "@/lib/shared";
import { useOpening } from "@/lib/welcome-back";
import type { StepChat } from "./show-in-chat";
import { usePracticeStart, type PracticeStart } from "./step-card";
import { Button, ErrorText, FONT, Icon, TYPE, usePalette } from "./ui";
import { SPACE } from "./spacing";

/** The text sizes of the accessibility settings start at 1.786. */
const LARGE_TEXT = 1.6;
/** The most of the screen height that the card takes with large text. */
const LARGE_TEXT_HEIGHT = 0.3;
/** The title stays on one row, so that the actions have room below it. */
const TITLE_TEXT_LIMIT = 2;

interface Props {
	/** A practice session shows no card. */
	record: { id: string; kind?: ChatKind };
	tree: PlanTree | null;
	chat: StepChat;
	/** The card took space from the transcript, so its end can be out of view. */
	onLayout: () => void;
}

/** The keyboard leaves no room for the card and the transcript on a small phone. */
function useKeyboardShown(): boolean {
	const [shown, setShown] = useState(false);
	useEffect(() => {
		const subs = [
			Keyboard.addListener("keyboardDidShow", () => setShown(true)),
			Keyboard.addListener("keyboardDidHide", () => setShown(false)),
		];
		return () => subs.forEach((sub) => sub.remove());
	}, []);
	return shown;
}

export function WelcomeBackCard(props: Props) {
	const { record, tree, chat } = props;
	const lesson = record.kind !== "practice";
	const { opening, close } = useOpening(record.id);
	const messages = chat.nativeMessages;
	const card = useMemo(
		() =>
			opening && lesson
				? welcomeBack({
						tree,
						messages,
						now: opening.now,
						timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
						closedAt: opening.closedAt,
					})
				: null,
		[opening, lesson, tree, messages],
	);
	const macFetch = useOptionalMacFetch();
	const onPhone = useMode() === "onPhone";
	// Here, not in CardBody: a start goes on while the keyboard hides the card.
	const practice = usePracticeStart(
		onPhone ? null : macFetch,
		record.id,
		(id) => tree?.nodes.find((n) => n.id === id)?.title ?? id,
		(id) => router.push({ pathname: "/session/[id]", params: { id } }),
		card !== null,
	);
	// A start error belongs to the card that started it.
	const { clearError } = practice;
	const cardId = card?.lastAt;
	useEffect(clearError, [clearError, cardId]);
	const typing = useKeyboardShown();
	if (!card || typing) return null;
	return (
		<CardBody
			{...props}
			card={card}
			practice={onPhone || card.warmUpStepIds.length === 0 ? null : practice}
			onClose={() => close(card.lastAt)}
		/>
	);
}

function CardBody({
	tree,
	chat,
	card,
	practice,
	onClose,
	onLayout,
}: Props & {
	card: WelcomeBack;
	/** Null: no "Warm me up". */
	practice: PracticeStart | null;
	onClose: () => void;
}) {
	const c = usePalette();
	const { height, fontScale } = useWindowDimensions();
	const large = fontScale >= LARGE_TEXT;
	const { current, next } = card;
	const step =
		tree && current ? stepChatTarget(tree, chat.nativeMessages, chat.messages, current.id) : null;
	const last = lastChatTarget(chat.nativeMessages, chat.messages);
	const days = (
		<Text style={[styles.text, { color: c.muted }]} testID="welcome-back-days">
			You were last here {card.days} days ago.
		</Text>
	);
	const steps = (
		<>
			{current ? (
				<View testID="welcome-back-current">
					<Text style={[styles.text, { color: c.text }]}>Your last step: {current.title}</Text>
					{current.summary ? (
						<Text style={[styles.text, { color: c.muted }]} numberOfLines={3}>
							{current.summary}
						</Text>
					) : null}
				</View>
			) : null}
			{next ? (
				<Text style={[styles.text, { color: c.text }]} testID="welcome-back-next">
					Next: {next.title}
				</Text>
			) : null}
		</>
	);
	const actions = (
		<>
			<View style={styles.actions}>
				{practice ? (
					<Button
						title="Warm me up"
						size="sm"
						onPress={() => practice.start(card.warmUpStepIds, WARM_UP_MAX_PROBLEMS)}
						busy={practice.busy}
						testID="welcome-back-warm-up"
					/>
				) : null}
				{step ? (
					<Button
						title="Start of this step"
						kind="plain"
						size="sm"
						onPress={() => chat.show(step)}
						testID="welcome-back-step-link"
					/>
				) : null}
				{last ? (
					<Button
						title="Last message"
						kind="plain"
						size="sm"
						onPress={() => chat.show(last)}
						testID="welcome-back-last-link"
					/>
				) : null}
			</View>
			{practice?.error ? <ErrorText testID="welcome-back-error">{practice.error}</ErrorText> : null}
		</>
	);
	return (
		<View
			style={[
				styles.card,
				{ backgroundColor: c.panel, borderColor: c.line },
				large && { maxHeight: Math.round(height * LARGE_TEXT_HEIGHT) },
			]}
			onLayout={onLayout}
			testID="welcome-back"
		>
			<View style={styles.header}>
				<View style={styles.heading}>
					<Text
						style={[styles.title, { color: c.text }]}
						maxFontSizeMultiplier={TITLE_TEXT_LIMIT}
						accessibilityRole="header"
					>
						Welcome back
					</Text>
					{large ? null : days}
				</View>
				<Pressable
					onPress={onClose}
					accessibilityRole="button"
					accessibilityLabel="Close the welcome back card"
					hitSlop={SPACE.md}
					testID="welcome-back-close"
				>
					<Icon name="xmark" size={14} color={c.muted} />
				</Pressable>
			</View>
			{large ? (
				<ScrollView
					style={styles.scroll}
					contentContainerStyle={styles.scrollContent}
					testID="welcome-back-scroll"
				>
					{actions}
					{days}
					{steps}
				</ScrollView>
			) : (
				<>
					{steps}
					{actions}
				</>
			)}
		</View>
	);
}

const styles = StyleSheet.create({
	card: {
		gap: SPACE.sm,
		marginHorizontal: SPACE.lg,
		marginTop: SPACE.sm,
		padding: SPACE.md,
		borderWidth: 1,
		borderRadius: 12,
	},
	header: { flexDirection: "row", alignItems: "flex-start", gap: SPACE.sm },
	heading: { flex: 1 },
	scroll: { flexGrow: 0, flexShrink: 1 },
	scrollContent: { gap: SPACE.sm },
	title: { ...TYPE.prose, fontFamily: FONT.prose, fontWeight: "600" },
	text: { ...TYPE.base, fontFamily: FONT.prose },
	actions: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
});
