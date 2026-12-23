/**
 * The lesson map as a sheet (issue 04 slice B, user decision 2026-11-14):
 * the steps of the latest plan as an indented list, each step marked
 * current, done or upcoming (src/lib/plan.ts). The "Plan" button in the
 * session header opens it. Issue 05 slice E puts the graph with the step
 * statuses on top of the list (user decision 2026-11-15); when the layout
 * fails, only the list shows (error state 14).
 *
 * Slice L1 (docs/practice/PLAN.md 4.5): each complete step shows its
 * strength ring and text ("New · Due tomorrow") from the computer. When the
 * computer cannot be reached, the last known data shows with "Last
 * updated …" and the error. Lessons that run on this phone show no ring.
 *
 * Slice L2 (PLAN.md 4.6 and 4.7): a tap on a step opens its card
 * (step-card.tsx), and "Practice whole topic" starts a practice of the most
 * due steps. Both close the sheet and open the new practice session.
 */
import { useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaView } from "react-native-safe-area-context";

import { useOptionalMacFetch } from "@/lib/connection-context";
import { useMode } from "@/lib/flags-context";
import { lastUpdatedText, useStepStrength, type StepStrength } from "@/lib/practice-steps";

import type { PlanStep, StepStatus } from "@/lib/plan";
import { ringText, type PlanTree, type PracticeStepView, type StepChatTarget } from "@/lib/shared";
import { PlanSheetGraph } from "./plan-graph";
import { PracticeTopic, StepCard, usePracticeStart } from "./step-card";
import { ShowInChat, type StepChat } from "./show-in-chat";
import { StrengthRing } from "./strength-ring";
import { alpha, Body, ErrorText, FONT, Icon, LABEL, TYPE, usePalette, type Palette } from "./ui";
import { SPACE } from "./spacing";

const STATUS_TEXT: Record<StepStatus, string> = {
	current: "Now",
	done: "Done",
	upcoming: "Next",
};

/** The desktop's current-node glow is yellow-400; the mark uses yellow-500 so
 *  that it reads on the Ivory page too (user decision 2026-11-15, mockup). */
const CURRENT_MARK = "#eab308";

function StepMark({ status, c }: { status: StepStatus; c: Palette }) {
	if (status === "done") return <Icon name="checkmark" size={14} color={c.ok} />;
	return (
		<Text style={[styles.mark, { color: status === "current" ? CURRENT_MARK : c.muted }]}>
			{status === "current" ? "●" : "○"}
		</Text>
	);
}

function StepRow({
	step,
	view,
	now,
	onOpen,
}: {
	step: PlanStep;
	view?: PracticeStepView;
	now: number;
	onOpen: () => void;
}) {
	const c = usePalette();
	const strength = view ? ringText(view, now) : null;
	const upcoming = step.status === "upcoming";
	return (
		<Pressable
			onPress={onOpen}
			style={({ pressed }) => [
				styles.step,
				{
					marginLeft: Math.min(step.depth, 6) * SPACE.lg,
					borderColor: c.line,
					backgroundColor: pressed ? c.hover : "transparent",
				},
			]}
			accessibilityRole="button"
			accessibilityHint="Opens the card of this step."
			accessibilityLabel={`${step.title}. ${STATUS_TEXT[step.status]}.${strength ? ` ${strength}.` : ""}`}
			testID={`plan-step-${step.id}`}
		>
			<View style={styles.markBox}>
				<StepMark status={step.status} c={c} />
			</View>
			<View style={styles.stepText}>
				<Text
					style={[
						styles.title,
						{
							color: upcoming ? alpha(c.muted, 0.8) : c.text,
							fontWeight: step.status === "current" ? "600" : "400",
						},
					]}
				>
					{step.title}
				</Text>
				{step.summary ? (
					<Text style={[styles.summary, { color: c.muted }]}>{step.summary}</Text>
				) : null}
				{view && strength ? (
					<View style={styles.strength}>
						<StrengthRing view={view} c={c} />
						<Text style={[LABEL, { color: c.muted }]} testID={`plan-step-strength-${step.id}`}>
							{strength}
						</Text>
					</View>
				) : null}
			</View>
			<Text
				style={[LABEL, styles.status, { color: step.status === "current" ? c.text : c.muted }]}
				testID={`plan-step-status-${step.id}`}
			>
				{STATUS_TEXT[step.status]}
			</Text>
		</Pressable>
	);
}

function StrengthNotice({ strength }: { strength: StepStrength | null }) {
	const c = usePalette();
	if (!strength?.error) return null;
	return (
		<View style={styles.notice}>
			<ErrorText testID="plan-strength-error">{strength.error}</ErrorText>
			{strength.updatedAt !== null ? (
				<Text style={[styles.summary, { color: c.muted }]} testID="plan-strength-updated">
					{lastUpdatedText(strength.updatedAt, strength.checkedAt)}
				</Text>
			) : null}
		</View>
	);
}

export function PlanSheet({
	visible,
	steps: given,
	tree,
	id,
	onClose,
	onOpenSession,
	chat,
}: {
	visible: boolean;
	steps: PlanStep[] | null;
	tree: PlanTree | null;
	/** The lesson's chat id: its step strengths show (slice L1). None: no rings. */
	id?: string;
	onClose: () => void;
	/** Opens a practice session that a step card made (slice L2), after the
	 *  sheet closes. Default: the session screen. */
	onOpenSession?: (id: string) => void;
	/** The open lesson's chat, for "Show in chat" (slice L4). */
	chat?: StepChat;
}) {
	const c = usePalette();
	const onPhone = useMode() === "onPhone";
	const macFetch = useOptionalMacFetch();
	const strength = useStepStrength(macFetch, id, visible && !onPhone);
	const [openStep, setOpenStep] = useState<string | null>(null);
	// A closed sheet forgets its card (state that follows a prop, set while rendering).
	const [shown, setShown] = useState(visible);
	if (shown !== visible) {
		setShown(visible);
		if (!visible) setOpenStep(null);
	}
	// The session screen has no steps for a closed sheet. Keep the last ones: the
	// sheet still shows while it slides away.
	const [last, setLast] = useState(given);
	if (visible && last !== given) setLast(given);
	const steps = visible ? given : last;
	const card = steps?.find((s) => s.id === openStep) ?? null;
	const titleOf = (stepId: string) => steps?.find((s) => s.id === stepId)?.title ?? stepId;
	const practice = usePracticeStart(
		onPhone ? null : macFetch,
		id,
		titleOf,
		(sessionId) => {
			setOpenStep(null);
			onClose();
			if (onOpenSession) onOpenSession(sessionId);
			else router.push({ pathname: "/session/[id]", params: { id: sessionId } });
		},
		visible,
	);
	const showCard = (stepId: string | null) => {
		practice.clearError();
		setOpenStep(stepId);
	};
	const showInChat = (target: StepChatTarget) => {
		onClose();
		chat?.show(target);
	};
	const statuses = useMemo(
		() => new Map((steps ?? []).map((s) => [s.id, s.status] as const)),
		[steps],
	);
	// The list stops its scroll while a pinch or drag on the graph runs.
	const [graphActive, setGraphActive] = useState(false);
	return (
		<Modal
			visible={visible}
			animationType="slide"
			presentationStyle="pageSheet"
			onRequestClose={onClose}
		>
			{/* A modal is its own native root: the graph gestures need this. */}
			<GestureHandlerRootView style={styles.sheet}>
				<SafeAreaView style={[styles.sheet, { backgroundColor: c.bg }]} testID="plan-sheet">
					<View style={[styles.header, { borderColor: c.line }]}>
						<Text style={[styles.sheetTitle, { color: c.text }]} accessibilityRole="header">
							The plan
						</Text>
						<Pressable
							onPress={onClose}
							accessibilityRole="button"
							accessibilityLabel="Close"
							hitSlop={SPACE.md}
							testID="plan-close"
							style={({ pressed }) => [
								styles.close,
								{ backgroundColor: pressed ? c.hover : "transparent" },
							]}
						>
							<Icon name="xmark" size={16} color={c.muted} />
						</Pressable>
					</View>
					<ScrollView contentContainerStyle={styles.list} scrollEnabled={!graphActive}>
						{steps && steps.length > 0 ? (
							<>
								{tree ? (
									<View style={styles.graph}>
										<PlanSheetGraph tree={tree} statuses={statuses} onActive={setGraphActive} />
									</View>
								) : null}
								<StrengthNotice strength={strength} />
								<PracticeTopic strength={strength} practice={practice} cardOpen={card !== null} />
								{steps.map((s) => (
									<StepRow
										key={s.id}
										step={s}
										view={strength?.views.get(s.id)}
										now={strength?.checkedAt ?? 0}
										onOpen={() => showCard(s.id)}
									/>
								))}
							</>
						) : (
							<Body muted testID="plan-empty">
								The teacher has not made a plan yet.
							</Body>
						)}
					</ScrollView>
					{card ? (
						<StepCard
							step={card}
							view={strength?.views.get(card.id)}
							strength={strength}
							practice={practice}
							onClose={() => showCard(null)}
							showInChat={
								chat && tree ? (
									<ShowInChat
										chat={{ ...chat, show: showInChat }}
										tree={tree}
										stepId={card.id}
										deleted={strength?.deleted === true}
									/>
								) : null
							}
						/>
					) : null}
				</SafeAreaView>
			</GestureHandlerRootView>
		</Modal>
	);
}

const styles = StyleSheet.create({
	sheet: { flex: 1 },
	header: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		paddingHorizontal: SPACE.lg,
		paddingVertical: SPACE.md,
		borderBottomWidth: 1,
	},
	sheetTitle: { ...TYPE.xl, fontFamily: FONT.title, fontWeight: "700" },
	close: { padding: SPACE.sm, borderRadius: 12 },
	list: { padding: SPACE.lg, paddingBottom: SPACE.xxl },
	graph: { marginBottom: SPACE.sm },
	step: {
		flexDirection: "row",
		alignItems: "flex-start",
		gap: SPACE.md,
		borderBottomWidth: 1,
		paddingVertical: SPACE.md,
	},
	markBox: { width: 16, height: 24, alignItems: "center", justifyContent: "center" },
	mark: { fontSize: 14, lineHeight: 24 },
	stepText: { flex: 1, gap: SPACE.xs },
	title: { ...TYPE.prose, fontFamily: FONT.prose },
	summary: { ...TYPE.base, fontFamily: FONT.prose },
	status: { lineHeight: 24 },
	strength: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
	notice: { gap: SPACE.xs, paddingVertical: SPACE.sm },
});
