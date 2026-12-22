/**
 * "Show in chat" on the step card (slice L4, docs/practice/PLAN.md 4.7): the
 * button, the jump of the transcript to the step's message, its spotlight
 * and the notice. The jump works without the computer: the phone has the
 * whole record of an open lesson.
 */
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
	SHOW_IN_CHAT,
	STEP_LESSON_DELETED,
	STEP_NEAREST_MESSAGE,
	STEP_NOT_IN_CHAT,
	STEP_SCROLL_FAILED,
	stepChatTarget,
	type LhMessage,
	type LhViewMessage,
	type PlanTree,
	type StepChatTarget,
} from "@/lib/shared";
import type { TranscriptRow } from "@/lib/transcript";
import { messageRow } from "@/lib/transcript-window";
import { Body, Button, FONT, Icon, TYPE, usePalette } from "./ui";
import { SPACE } from "./spacing";

const SPOTLIGHT_MS = 3_000;
const NOTICE_MS = 8_000;

/** The open lesson's chat, as the step card needs it. */
export interface StepChat {
	messages: readonly LhViewMessage[];
	nativeMessages: readonly LhMessage[];
	/** Go to the message. The Plan sheet closes first. */
	show: (target: StepChatTarget) => void;
}

/** The step card's button, or the reason why the lesson cannot go to the step. */
export function ShowInChat({
	chat,
	tree,
	stepId,
	deleted,
}: {
	chat: StepChat;
	tree: PlanTree;
	stepId: string;
	/** The computer says that the lesson does not exist anymore. */
	deleted: boolean;
}) {
	const target = deleted ? null : stepChatTarget(tree, chat.nativeMessages, chat.messages, stepId);
	if (!target)
		return (
			<Body muted testID="step-card-no-chat">
				{deleted ? STEP_LESSON_DELETED : STEP_NOT_IN_CHAT}
			</Body>
		);
	return (
		<Button
			title={SHOW_IN_CHAT}
			kind="plain"
			onPress={() => chat.show(target)}
			testID="step-card-show-in-chat"
		/>
	);
}

/** A value that goes away after `ms`. */
function useBrief<T>(ms: number) {
	const [held, setHeld] = useState<{ value: T } | null>(null);
	useEffect(() => {
		if (!held) return;
		const timer = setTimeout(() => setHeld(null), ms);
		return () => clearTimeout(timer);
	}, [held, ms]);
	return [
		held?.value ?? null,
		(value: T | null) => setHeld(value === null ? null : { value }),
	] as const;
}

/** The session screen's part. `openAt` draws the transcript from a row. */
export function useShowInChat(
	messages: readonly LhViewMessage[],
	nativeMessages: readonly LhMessage[],
	rows: readonly TranscriptRow[],
	openAt: (row: number) => void,
) {
	const [spotlight, setSpotlight] = useBrief<number>(SPOTLIGHT_MS);
	const [notice, setNotice] = useBrief<string>(NOTICE_MS);
	const show = (target: StepChatTarget) => {
		const row = messageRow(rows, messages, target.messageId);
		setSpotlight(row);
		if (row === null) return setNotice(STEP_SCROLL_FAILED);
		openAt(row);
		setNotice(target.kind === "nearest" ? STEP_NEAREST_MESSAGE : null);
	};
	const chat: StepChat = { messages, nativeMessages, show };
	return {
		chat,
		/** The highlighted row: its place in the whole record. */
		spotlight,
		notice: <ChatNotice text={notice} onClose={() => setNotice(null)} />,
	};
}

/** A short line over the top of the transcript. */
function ChatNotice({ text, onClose }: { text: string | null; onClose: () => void }) {
	const c = usePalette();
	if (text === null) return null;
	return (
		<View
			style={[styles.notice, { backgroundColor: c.panel, borderColor: c.line }]}
			accessibilityLiveRegion="polite"
			testID="show-in-chat-notice"
		>
			<Text style={[styles.text, { color: c.text }]}>{text}</Text>
			<Pressable
				onPress={onClose}
				accessibilityRole="button"
				accessibilityLabel="Close the notice"
				hitSlop={SPACE.md}
				testID="show-in-chat-notice-close"
			>
				<Icon name="xmark" size={14} color={c.muted} />
			</Pressable>
		</View>
	);
}

const styles = StyleSheet.create({
	notice: {
		position: "absolute",
		top: SPACE.sm,
		left: SPACE.lg,
		right: SPACE.lg,
		flexDirection: "row",
		alignItems: "flex-start",
		gap: SPACE.sm,
		padding: SPACE.md,
		borderWidth: 1,
		borderRadius: 12,
	},
	text: { ...TYPE.base, flex: 1, fontFamily: FONT.prose },
});
