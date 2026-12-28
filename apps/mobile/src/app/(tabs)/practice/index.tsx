/**
 * The Practice tab (issue 20, slice C): the "Due" section (slice L3), the
 * study card (slice L6), the "Continue practice" card, then the practice
 * sessions by time (Today, This week, Earlier) with the problem count on
 * each row. The desktop keeps practice sessions out of the folders.
 */
import { useMemo } from "react";
import { RefreshControl, StyleSheet, Text, View } from "react-native";

import { DueCard } from "@/components/due-card";
import { kindOf, useSessionList } from "@/components/session-list";
import { ContinueCardFrame, ShelfSectionView } from "@/components/shelf";
import { SPACE } from "@/components/spacing";
import { StudyCard, useStudySummary } from "@/components/study-card";
import { TabScreen } from "@/components/tab-screen";
import { ErrorBanner, FONT, TYPE, usePalette } from "@/components/ui";
import { useConnection } from "@/lib/connection-context";
import { isReady } from "@/lib/connection-monitor";
import { useDuePractice } from "@/lib/practice-due";
import {
	practiceBadge,
	practiceGroups,
	practiceLine,
	problemCount,
	problemLabel,
} from "@/lib/practice-shelf";
import type { ChatListItem } from "@/lib/shared";
import { continueSession } from "@/lib/teach-shelf";
import { usePull } from "@/lib/use-pull";

const PRACTICE_CARD_IDS = {
	card: "practice-continue-card",
	badge: "practice-continue-badge",
	line: "practice-continue-line",
	button: "practice-continue",
};

function countOf(chat: ChatListItem) {
	const count = problemCount(chat);
	// An older Mac sends no count: the row shows no number.
	return count === null ? undefined : { text: problemLabel(count), testID: `problems-${chat.id}` };
}

export default function PracticeTab() {
	const { state } = useConnection();
	const c = usePalette();
	const connected = isReady(state);
	const list = useSessionList(connected);
	const due = useDuePractice();
	const study = useStudySummary(connected);
	const pull = usePull(list.busy, () => {
		list.refresh();
		due.refresh();
		study.refresh();
	});
	const chats = useMemo(
		() => (list.chats === null ? null : list.chats.filter((chat) => kindOf(chat) === "practice")),
		[list.chats],
	);
	// The groups use the time of the last list read; a new read (focus, events) moves them.
	const groups = useMemo(() => (chats ? practiceGroups(chats, new Date()) : []), [chats]);
	const newest = chats ? continueSession(chats) : null;
	const note = (text: string) => (
		<Text style={[styles.note, { color: c.muted }]} testID="sessions-note">
			{text}
		</Text>
	);
	return (
		<TabScreen
			title="Practice"
			kind="practice"
			refreshControl={<RefreshControl {...pull} tintColor={c.muted} />}
		>
			{list.error ? <ErrorBanner testID="sessions-error" text={list.error} /> : null}
			<DueCard due={due} />
			<StudyCard study={study} />
			{chats === null ? (
				!connected ? (
					note("Connect to the computer to see your sessions.")
				) : list.error ? null : (
					note("Loading…")
				)
			) : chats.length === 0 ? (
				note("Start a practice session to begin.")
			) : (
				<View style={styles.shelf}>
					{newest ? (
						<ContinueCardFrame
							heading="Continue practice"
							chat={newest}
							badge={practiceBadge(newest)}
							line={practiceLine(newest)}
							ids={PRACTICE_CARD_IDS}
						/>
					) : null}
					{groups.map((group) => (
						<ShelfSectionView
							key={group.key}
							label={group.label}
							testID={`time-${group.key}`}
							sessions={group.sessions}
							countOf={countOf}
						/>
					))}
				</View>
			)}
		</TabScreen>
	);
}

const styles = StyleSheet.create({
	shelf: { gap: SPACE.lg },
	note: { ...TYPE.xs, fontFamily: FONT.ui, paddingHorizontal: SPACE.sm },
});
