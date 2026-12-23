/**
 * The "Due" section at the top of the Practice tab (slice L3,
 * docs/practice/PLAN.md 4.6): the steps of all lessons that are due today,
 * most overdue first. A tap makes the practice on the computer and opens it;
 * nothing is made before the tap.
 *
 * Error states (PLAN.md 6): when the phone cannot reach the computer, the
 * last known list stays with "Last updated …", and the card says that
 * practice needs the computer. With no due steps and no error, the section
 * does not show.
 */
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { openSession } from "@/components/shelf";
import { SPACE } from "@/components/spacing";
import { usePracticeStarter } from "@/components/step-card";
import { StrengthRing } from "@/components/strength-ring";
import { ErrorText, FONT, Icon, LABEL, Spinner, TYPE, usePalette } from "@/components/ui";
import { useMacFetch } from "@/lib/connection-context";
import type { DuePractice } from "@/lib/practice-due";
import { PRACTICE_NEEDS_COMPUTER } from "@/lib/practice-start";
import { lastUpdatedText } from "@/lib/practice-steps";
import { dueStepText, type DueStepView } from "@/lib/shared";

/** A long list shows this many steps first, so the sessions stay near. */
export const DUE_ROWS = 5;

const keyOf = (step: DueStepView) => `${step.lessonChatId}/${step.stepId}`;

function DueRow({
	step,
	now,
	first,
	disabled,
	busy,
	onPress,
}: {
	step: DueStepView;
	now: number;
	first: boolean;
	disabled: boolean;
	busy: boolean;
	onPress: () => void;
}) {
	const c = usePalette();
	const text = dueStepText(step, now);
	return (
		<Pressable
			testID={`due-step-${step.stepId}`}
			accessibilityRole="button"
			accessibilityLabel={`Practice ${step.stepTitle}, ${step.lessonTitle}, ${text}`}
			accessibilityState={{ disabled, busy }}
			disabled={disabled}
			onPress={onPress}
			style={({ pressed }) => [
				styles.row,
				first ? null : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.line },
				pressed ? { backgroundColor: c.hover } : null,
			]}
		>
			<StrengthRing view={step} c={c} testID={`due-ring-${step.stepId}`} />
			<View style={styles.rowText}>
				<Text
					style={[styles.title, { color: disabled && !busy ? c.muted : c.text }]}
					numberOfLines={2}
				>
					{step.stepTitle}
				</Text>
				<Text style={[styles.line, { color: c.muted }]} numberOfLines={1}>
					{step.lessonTitle}
				</Text>
				<Text style={[styles.line, { color: c.muted }]} testID={`due-text-${step.stepId}`}>
					{text}
				</Text>
			</View>
			{busy ? <Spinner size={12} /> : <Icon name="chevron.right" size={12} color={c.muted} />}
		</Pressable>
	);
}

/** The section for the state of useDuePractice (the tab owns the state, so
 *  pull to refresh reads again). */
export function DueCard({ due }: { due: DuePractice }) {
	const c = usePalette();
	// The tab stays mounted when the learner goes to another tab: a practice
	// that is ready only then does not move them.
	const [focused, setFocused] = useState(false);
	useFocusEffect(
		useCallback(() => {
			setFocused(true);
			return () => setFocused(false);
		}, []),
	);
	const practice = usePracticeStarter(useMacFetch(), openSession, focused);
	const [all, setAll] = useState(false);
	const [started, setStarted] = useState<string | null>(null);
	const { steps, error, offline, updatedAt, now, refresh } = due;
	// A refused start can mean that the list is old (the lesson was deleted,
	// or its plan changed): read it again.
	useEffect(() => {
		if (practice.error) refresh();
	}, [practice.error, refresh]);
	if (steps.length === 0 && !error && !practice.error) return null;
	const rows = all ? steps : steps.slice(0, DUE_ROWS);
	return (
		<View style={styles.group}>
			<Text style={[LABEL, styles.label, { color: c.muted }]} accessibilityRole="header">
				Due
			</Text>
			<View
				testID="due-card"
				style={[styles.card, { backgroundColor: c.panel, borderColor: c.line }]}
			>
				{(offline || error) && updatedAt !== null ? (
					<Text style={[styles.line, styles.pad, { color: c.muted }]} testID="due-updated">
						{lastUpdatedText(updatedAt, now)}
					</Text>
				) : null}
				{offline ? (
					<View style={styles.pad}>
						<ErrorText testID="due-offline">{PRACTICE_NEEDS_COMPUTER}</ErrorText>
					</View>
				) : null}
				{error ? (
					<View style={[styles.pad, styles.errorRow]}>
						<View style={styles.rowText}>
							<ErrorText testID="due-error">{error}</ErrorText>
						</View>
						<Pressable
							testID="due-retry"
							accessibilityRole="button"
							onPress={refresh}
							hitSlop={SPACE.sm}
						>
							<Text style={[styles.more, { color: c.primary }]}>Try again</Text>
						</Pressable>
					</View>
				) : null}
				{practice.error ? (
					<View style={[styles.pad, styles.errorRow]}>
						<View style={styles.rowText}>
							<ErrorText testID="due-start-error">{practice.error}</ErrorText>
						</View>
						<Pressable
							testID="due-start-error-close"
							accessibilityRole="button"
							onPress={practice.clearError}
							hitSlop={SPACE.sm}
						>
							<Text style={[styles.more, { color: c.primary }]}>Close</Text>
						</Pressable>
					</View>
				) : null}
				{rows.map((step, i) => (
					<DueRow
						key={keyOf(step)}
						step={step}
						now={now}
						first={i === 0}
						disabled={!due.canPractice || practice.busy}
						busy={practice.busy && started === keyOf(step)}
						onPress={() => {
							const source = { lessonChatId: step.lessonChatId, stepIds: [step.stepId] };
							if (practice.start(source, [step.stepTitle])) setStarted(keyOf(step));
						}}
					/>
				))}
				{steps.length > DUE_ROWS ? (
					<Pressable
						testID="due-more"
						accessibilityRole="button"
						onPress={() => setAll((v) => !v)}
						style={styles.pad}
					>
						<Text style={[styles.more, { color: c.primary }]}>
							{all ? "Show fewer" : `Show all ${steps.length}`}
						</Text>
					</Pressable>
				) : null}
			</View>
		</View>
	);
}

const styles = StyleSheet.create({
	group: { gap: SPACE.xs },
	label: { paddingHorizontal: SPACE.xs },
	card: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
	pad: { paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm },
	errorRow: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
	row: {
		flexDirection: "row",
		alignItems: "center",
		gap: SPACE.sm,
		paddingHorizontal: SPACE.md,
		paddingVertical: SPACE.sm,
	},
	rowText: { flex: 1 },
	title: { ...TYPE.base, fontFamily: FONT.ui },
	line: { ...TYPE.xs, fontFamily: FONT.ui },
	more: { ...TYPE.sm, fontFamily: FONT.ui },
});
