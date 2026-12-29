/**
 * Slice L2 (docs/practice/PLAN.md 4.6 and 4.7): the step card and practice
 * from plan steps on the phone. A tap on a step row of the Plan sheet opens
 * the card at the bottom of the sheet: the title, the summary, the ring,
 * the due text, the number of practice sessions and "Practice this step".
 * "Practice whole topic" sits above the step list.
 *
 * The practice of a lesson runs where the lesson runs. When the last read of
 * the steps found no computer, the buttons are off and the card says so
 * (PLAN.md 6).
 */
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { PRACTICE_NEEDS_COMPUTER, startStepPractice } from "@/lib/practice-start";
import type { StepStrength } from "@/lib/practice-steps";
import {
	ringText,
	sessionsText,
	topicPracticeSteps,
	type PracticeSource,
	type PracticeStepView,
} from "@/lib/shared";
import { describePracticeError, isConnectionError, type UserMessage } from "@/lib/user-error";
import { StrengthRing } from "./strength-ring";
import { Body, Button, ErrorText, FONT, Icon, LABEL, TYPE, usePalette } from "./ui";
import { SPACE } from "./spacing";

/** A push takes the focus from the screen at once. A screen that still has
 *  the focus after this time stayed: the push did nothing. */
export const OPEN_WAIT_MS = 2_000;

export interface PracticeStart {
	/** From the tap until the learner comes back to the surface, or until the
	 *  start did not open. */
	busy: boolean;
	error: UserMessage | null;
	/** `maxProblems`: the limit of a warm-up (slice L5). */
	start: (stepIds: string[], maxProblems?: number) => void;
	clearError: () => void;
}

/** The one practice start of the Plan sheet and the due list (slice L3):
 *  make the practice of `source` and open it with `onOpen`. When the learner
 *  leaves the surface during the start (`open` is false), the practice does
 *  not open: it waits in the session list with its first message.
 *
 *  One practice for each start: the start stays locked after the open. The
 *  surface still takes taps while the new screen slides in. */
export function usePracticeStarter(
	fetchImpl: typeof fetch | null,
	onOpen: (id: string) => void,
	open: boolean,
) {
	const openNow = useRef(open);
	useEffect(() => {
		openNow.current = open;
		return () => {
			openNow.current = false;
		};
	}, [open]);
	const [busy, setBusy] = useState(false);
	// A ref too: two taps can come before the next render.
	const lock = useRef<"free" | "starting" | "opened">("free");
	const focused = useRef(true);
	const wait = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const release = useCallback(() => {
		clearTimeout(wait.current);
		lock.current = "free";
		setBusy(false);
	}, []);
	useFocusEffect(
		useCallback(() => {
			focused.current = true;
			if (lock.current === "opened") release();
			return () => {
				focused.current = false;
			};
		}, [release]),
	);
	useEffect(() => () => clearTimeout(wait.current), []);
	const [error, setError] = useState<UserMessage | null>(null);
	/** False: another start still runs, so this one does nothing. */
	const start = (source: PracticeSource, stepTitles: readonly string[]): boolean => {
		if (!fetchImpl || source.stepIds.length === 0 || lock.current !== "free") return false;
		lock.current = "starting";
		setBusy(true);
		setError(null);
		startStepPractice(fetchImpl, source, stepTitles).then(
			(id) => {
				if (!openNow.current) return release();
				lock.current = "opened";
				wait.current = setTimeout(() => {
					if (focused.current) release();
				}, OPEN_WAIT_MS);
				onOpen(id);
			},
			(e: unknown) => {
				release();
				setError(describePracticeError(e));
			},
		);
		return true;
	};
	const clearError = useCallback(() => setError(null), []);
	return { busy, error, start, clearError };
}

/** Start a practice of `stepIds` of one lesson and open it with `onOpen`. */
export function usePracticeStart(
	fetchImpl: typeof fetch | null,
	lessonChatId: string | undefined,
	titleOf: (stepId: string) => string,
	onOpen: (id: string) => void,
	open: boolean,
): PracticeStart {
	const starter = usePracticeStarter(fetchImpl, onOpen, open);
	return {
		...starter,
		start: (stepIds, maxProblems) => {
			if (!lessonChatId) return;
			const limit = maxProblems === undefined ? {} : { maxProblems };
			starter.start({ lessonChatId, stepIds, ...limit }, stepIds.map(titleOf));
		},
	};
}

/** True when the phone can ask the computer for a practice now. */
function canPractice(strength: StepStrength | null): boolean {
	return strength !== null && !isConnectionError(strength.error);
}

/** "Practice whole topic": the most due complete steps, at most 5. No
 *  complete step: nothing. */
export function PracticeTopic({
	strength,
	practice,
	cardOpen,
}: {
	strength: StepStrength | null;
	practice: PracticeStart;
	/** The card shows the start error itself while it is open. */
	cardOpen: boolean;
}) {
	if (!strength || strength.views.size === 0) return null;
	const topic = topicPracticeSteps([...strength.views.values()]);
	return (
		<View style={styles.topic}>
			<Button
				title="Practice whole topic"
				kind="plain"
				size="sm"
				onPress={() => practice.start(topic)}
				disabled={!canPractice(strength)}
				busy={practice.busy && !cardOpen}
				testID="plan-practice-topic"
			/>
			{!canPractice(strength) ? (
				<ErrorText testID="plan-practice-offline">{PRACTICE_NEEDS_COMPUTER}</ErrorText>
			) : null}
			{practice.error && !cardOpen ? (
				<ErrorText testID="plan-practice-error">{practice.error}</ErrorText>
			) : null}
		</View>
	);
}

/** The card of one step, at the bottom of the Plan sheet. */
export function StepCard({
	step,
	view,
	strength,
	practice,
	onClose,
	showInChat,
}: {
	step: { id: string; title: string; summary?: string };
	view: PracticeStepView | undefined;
	/** The step strengths; null when the lesson runs on this phone. */
	strength: StepStrength | null;
	practice: PracticeStart;
	onClose: () => void;
	/** The "Show in chat" part (slice L4). */
	showInChat?: ReactNode;
}) {
	const c = usePalette();
	return (
		<View
			style={[styles.card, { backgroundColor: c.bg, borderColor: c.line }]}
			accessibilityViewIsModal
			testID="step-card"
		>
			<View style={styles.cardHeader}>
				<Text
					style={[styles.title, { color: c.text }]}
					accessibilityRole="header"
					testID="step-card-title"
				>
					{step.title}
				</Text>
				<Pressable
					onPress={onClose}
					accessibilityRole="button"
					accessibilityLabel="Close the step card"
					hitSlop={SPACE.md}
					testID="step-card-close"
					style={({ pressed }) => [
						styles.close,
						{ backgroundColor: pressed ? c.hover : "transparent" },
					]}
				>
					<Icon name="xmark" size={14} color={c.muted} />
				</Pressable>
			</View>
			{step.summary ? (
				<Text style={[styles.summary, { color: c.muted }]} testID="step-card-summary">
					{step.summary}
				</Text>
			) : null}
			{view && strength ? (
				<>
					<View style={styles.strength}>
						<StrengthRing view={view} c={c} testID="step-card-ring" />
						<Text style={[LABEL, { color: c.muted }]} testID="step-card-strength">
							{ringText(view, strength.checkedAt)}
						</Text>
					</View>
					<Text style={[LABEL, { color: c.muted }]} testID="step-card-sessions">
						{sessionsText(view.sessions)}
					</Text>
					<Button
						title="Practice this step"
						onPress={() => practice.start([step.id])}
						disabled={!canPractice(strength)}
						busy={practice.busy}
						testID="step-card-practice"
					/>
					{!canPractice(strength) ? (
						<ErrorText testID="step-card-offline">{PRACTICE_NEEDS_COMPUTER}</ErrorText>
					) : null}
					{practice.error ? <ErrorText testID="step-card-error">{practice.error}</ErrorText> : null}
				</>
			) : strength?.deleted ? null : strength?.error && strength.updatedAt === null ? (
				// Nothing is known about the step: do not say that it is not complete.
				canPractice(strength) ? (
					<ErrorText testID="step-card-load-error">{strength.error}</ErrorText>
				) : (
					<ErrorText testID="step-card-offline">{PRACTICE_NEEDS_COMPUTER}</ErrorText>
				)
			) : strength ? (
				<Body muted testID="step-card-not-complete">
					Practice opens when the lesson moves past this step.
				</Body>
			) : null}
			{showInChat}
		</View>
	);
}

const styles = StyleSheet.create({
	topic: { gap: SPACE.xs, paddingVertical: SPACE.sm, alignItems: "flex-start" },
	card: {
		position: "absolute",
		left: 0,
		right: 0,
		bottom: 0,
		gap: SPACE.sm,
		padding: SPACE.lg,
		paddingBottom: SPACE.xxl,
		borderTopWidth: 1,
		borderTopLeftRadius: 16,
		borderTopRightRadius: 16,
	},
	cardHeader: { flexDirection: "row", alignItems: "flex-start", gap: SPACE.sm },
	title: { ...TYPE.prose, flex: 1, fontFamily: FONT.prose, fontWeight: "600" },
	summary: { ...TYPE.base, fontFamily: FONT.prose },
	strength: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
	close: { padding: SPACE.xs, borderRadius: 10 },
});
