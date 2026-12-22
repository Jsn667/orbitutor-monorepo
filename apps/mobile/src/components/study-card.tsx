/**
 * The study card at the top of the Practice tab (slice L6, PLAN.md 4.9):
 * the study days of the current run, the rest days left this week, the month
 * calendar in 4 shades and the counts. Calm by design (owner): no loss text,
 * no badge, no notification. The text comes from core
 * (`@orbitutor/core/study-labels`), the same as on the desktop.
 *
 * Error states: an older computer asks for an update; a bad body or a server
 * error shows a clear message. After an error the card keeps the last data
 * that it read. With no connection and no data, the card shows nothing (the
 * tab already says to connect).
 */
import {
	STUDY_COUNT_ROWS,
	STUDY_WEEKDAYS,
	calendarDayLabel,
	studyDaysLabel,
	studyLines,
} from "@orbitutor/core/study-labels";
import type { StudySummary } from "@orbitutor/core/study-summary";
import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { SPACE } from "@/components/spacing";
import { ErrorText, FONT, LABEL, TYPE, alpha, usePalette } from "@/components/ui";
import { useMacFetch } from "@/lib/connection-context";
import { useServerEvent } from "@/lib/server-events-context";
import { readStudySummary } from "@/lib/study-api";
import { describeError, type UserMessage } from "@/lib/user-error";

const MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
] as const;

/** The opacity of the primary color for shades 1 to 3 (shade 0 uses the line color). */
const SHADE_OPACITY = [0, 0.3, 0.6, 1] as const;

/** Reads the summary when the tab gets focus and after each turn. */
export function useStudySummary(enabled: boolean): {
	summary: StudySummary | null;
	error: UserMessage | null;
} {
	const macFetch = useMacFetch();
	const [summary, setSummary] = useState<StudySummary | null>(null);
	const [error, setError] = useState<UserMessage | null>(null);
	const refresh = useCallback(() => {
		if (!enabled) return;
		readStudySummary(macFetch)
			.then((s) => {
				setSummary(s);
				setError(null);
			})
			.catch((e: unknown) => setError(describeError(e)));
	}, [enabled, macFetch]);
	useFocusEffect(refresh);
	useServerEvent("turn-settled", refresh);
	return { summary, error };
}

function MonthGrid({ summary }: { summary: StudySummary }) {
	const c = usePalette();
	const { calendar } = summary;
	const [year, month] = calendar.month.split("-").map(Number) as [number, number];
	const cells = [
		...Array.from({ length: calendar.leadingBlanks }, (_, i) => (
			<View key={`b${i}`} style={styles.cell} testID="study-blank" />
		)),
		...calendar.days.map((day) => (
			<View key={day.date} style={styles.cell}>
				<View
					testID={`study-day-${day.date}`}
					accessible
					accessibilityLabel={calendarDayLabel(day)}
					style={[
						styles.day,
						day.future
							? {
									borderColor: c.line,
									borderWidth: StyleSheet.hairlineWidth,
									borderStyle: "dashed",
								}
							: {
									backgroundColor:
										day.shade === 0 ? c.line : alpha(c.primary, SHADE_OPACITY[day.shade]),
								},
						day.date === summary.today ? { borderColor: c.text, borderWidth: 1 } : null,
					]}
				/>
			</View>
		)),
	];
	return (
		<View style={styles.month}>
			<Text
				style={[LABEL, { color: c.muted }]}
				testID="study-month"
			>{`${MONTHS[month - 1]} ${year}`}</Text>
			<View style={styles.grid} accessibilityLabel="Study calendar">
				{STUDY_WEEKDAYS.map((name, i) => (
					<View key={`h${i}`} style={styles.cell}>
						<Text style={[styles.weekday, { color: c.muted }]} importantForAccessibility="no">
							{name}
						</Text>
					</View>
				))}
				{cells}
			</View>
		</View>
	);
}

function Counts({ summary }: { summary: StudySummary }) {
	const c = usePalette();
	return (
		<View style={styles.counts}>
			<View style={styles.countRow}>
				<Text style={[styles.countLabel, { color: c.muted }]} />
				<Text style={[styles.countValue, { color: c.muted }]}>This week</Text>
				<Text style={[styles.countValue, { color: c.muted }]}>In total</Text>
			</View>
			{STUDY_COUNT_ROWS.map(({ key, label }) => (
				<View key={key} style={styles.countRow} testID={`study-count-${key}`}>
					<Text style={[styles.countLabel, { color: c.muted }]}>{label}</Text>
					<Text style={[styles.countValue, { color: c.text }]}>{summary.counts.week[key]}</Text>
					<Text style={[styles.countValue, { color: c.text }]}>{summary.counts.total[key]}</Text>
				</View>
			))}
		</View>
	);
}

export function StudyCard({ enabled }: { enabled: boolean }) {
	const c = usePalette();
	const { summary, error } = useStudySummary(enabled);
	if (!summary && !error) return null;
	return (
		<View style={styles.group}>
			<Text style={[LABEL, styles.label, { color: c.muted }]} accessibilityRole="header">
				Study days
			</Text>
			<View
				testID="study-card"
				style={[styles.card, { backgroundColor: c.panel, borderColor: c.line }]}
			>
				{error ? <ErrorText testID="study-error">{error}</ErrorText> : null}
				{summary ? (
					<>
						<View>
							<Text style={[styles.streak, { color: c.text }]} testID="study-streak">
								{studyDaysLabel(summary.streak)}
							</Text>
							{studyLines(summary).map((line) => (
								<Text key={line} style={[styles.line, { color: c.muted }]} testID="study-line">
									{line}
								</Text>
							))}
						</View>
						<MonthGrid summary={summary} />
						<Counts summary={summary} />
					</>
				) : null}
			</View>
		</View>
	);
}

const CELL = `${100 / 7}%` as const;

const styles = StyleSheet.create({
	group: { gap: SPACE.xs },
	label: { paddingHorizontal: SPACE.xs },
	card: {
		borderRadius: 14,
		borderWidth: StyleSheet.hairlineWidth,
		padding: SPACE.md,
		gap: SPACE.md,
	},
	streak: { ...TYPE.lg, fontFamily: FONT.ui },
	line: { ...TYPE.xs, fontFamily: FONT.ui },
	month: { gap: SPACE.xs },
	/** A compact grid: 7 columns, at most 280 points wide. */
	grid: { flexDirection: "row", flexWrap: "wrap", maxWidth: 280 },
	cell: { width: CELL, padding: SPACE.xs },
	day: { aspectRatio: 1, borderRadius: 4 },
	weekday: { ...TYPE.xs, fontFamily: FONT.ui, textAlign: "center" },
	counts: { gap: SPACE.xs },
	countRow: { flexDirection: "row", alignItems: "baseline" },
	countLabel: { ...TYPE.xs, fontFamily: FONT.ui, flex: 1 },
	countValue: { ...TYPE.xs, fontFamily: FONT.ui, width: 72, textAlign: "right" },
});
