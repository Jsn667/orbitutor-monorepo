/**
 * The phone's onboarding wizard (slice L8, docs/practice/PLAN.md 4.10): a
 * full-screen page flow at the first start, one step on each page, with Back
 * and Skip on each page. Pages: welcome, pair with a computer, dictation,
 * first lesson.
 *
 * - The root layout opens it when `phoneOnboardingDue` says so. Settings opens
 *   it with "Run setup again" (`?again=1`), at its first page.
 * - It stores only "done" (Next, or a pairing that works) or "skipped" (Skip)
 *   for each page, in the phone's own record (D-029). Back stores nothing.
 * - At the end of the first run, the root layout's guards decide the next
 *   screen: the home screen, or the first screen of an unpaired phone. The
 *   first lesson opens on top of the home screen.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { ONBOARDING_COPY, OnboardingPageBody, pageCopy } from "@/components/onboarding-pages";
import { SPACE } from "@/components/spacing";
import { Body, Button, ErrorText, FONT, Title, TYPE, usePalette } from "@/components/ui";
import { useConnection } from "@/lib/connection-context";
import { useMode } from "@/lib/flags-context";
import { ONBOARDING_SAVE_FAILED, PHONE_ONBOARDING_PAGES } from "@/lib/onboarding";
import { useOnboarding } from "@/lib/onboarding-context";
import { firstOpenPage, type OnboardingPageStatus } from "@/lib/shared";
import type { UserMessage } from "@/lib/user-error";

const PAGES = PHONE_ONBOARDING_PAGES;

export default function OnboardingScreen() {
	const c = usePalette();
	const { again } = useLocalSearchParams<{ again?: string }>();
	const { snapshot, store } = useOnboarding();
	const { state } = useConnection();
	const onPhone = useMode() === "onPhone";
	const [index, setIndex] = useState(() => (again ? 0 : firstOpenPage(snapshot.section, PAGES)));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<UserMessage | null>(null);
	/** The pairing panel's message: in the footer, where a small phone shows it. */
	const [pairError, setPairError] = useState<UserMessage | null>(null);
	/** The page and the save of now. A pairing result can come from an older
	 *  render, after the learner left the page. */
	const now = useRef({ index, busy: false });
	function go(next: number) {
		now.current.index = next;
		setPairError(null);
		setIndex(next);
	}

	const page = PAGES[index]!;
	const last = index === PAGES.length - 1;
	const copy = pageCopy(page);
	const pairedWith = "connection" in state ? state.connection.name : null;
	const lessonsReady = pairedWith !== null || onPhone;
	const allowed = page !== "phone" || lessonsReady;

	async function complete(status: OnboardingPageStatus, from = index) {
		// One save at a time, and only for the page that shows now.
		if (now.current.busy || now.current.index !== from) return;
		now.current.busy = true;
		setBusy(true);
		setError(null);
		const saved = await store.setPage(page, status);
		now.current.busy = false;
		setBusy(false);
		if (!saved) {
			setError(ONBOARDING_SAVE_FAILED);
			return;
		}
		if (!last) {
			go(index + 1);
			return;
		}
		const lesson = status === "done" && lessonsReady;
		if (again) {
			// From Settings: the stack below is the home screen and Settings.
			if (lesson) router.replace("/new-session");
			else router.back();
			return;
		}
		// The first run: the root layout's guards open the right screen. A
		// lesson opens on top of the home screen, so Back goes there.
		router.replace("/");
		if (lesson) router.push("/new-session");
	}

	const primary = !last
		? ONBOARDING_COPY.next
		: lessonsReady
			? ONBOARDING_COPY.lesson.start
			: ONBOARDING_COPY.lesson.finish;
	return (
		<SafeAreaView style={[styles.screen, { backgroundColor: c.bg }]} testID="onboarding-wizard">
			<ScrollView
				contentContainerStyle={styles.scroll}
				keyboardShouldPersistTaps="handled"
				automaticallyAdjustKeyboardInsets
			>
				<View style={styles.header}>
					<Text style={[styles.step, { color: c.muted }]} testID="onboarding-step">
						{ONBOARDING_COPY.step(index, PAGES.length)}
					</Text>
					<View style={styles.bars} accessibilityElementsHidden importantForAccessibility="no">
						{PAGES.map((id, i) => (
							<View
								key={id}
								style={[styles.bar, { backgroundColor: i <= index ? c.text : c.line }]}
							/>
						))}
					</View>
					<Title>{copy.title}</Title>
					<Body muted>{copy.lead}</Body>
				</View>
				<View key={page} style={styles.body}>
					<OnboardingPageBody
						page={page}
						pairedWith={pairedWith}
						lessonsReady={lessonsReady}
						onPaired={() => void complete("done", PAGES.indexOf("phone"))}
						onPairingError={setPairError}
					/>
				</View>
			</ScrollView>
			<View style={[styles.footer, { borderColor: c.line }]}>
				{error ? <ErrorText testID="onboarding-error">{error}</ErrorText> : null}
				{pairError && page === "phone" ? (
					<ErrorText testID="onboarding-pair-error">{pairError}</ErrorText>
				) : null}
				{allowed ? null : (
					<Text style={[styles.step, { color: c.muted }]} testID="onboarding-needed">
						{ONBOARDING_COPY.phone.needed}
					</Text>
				)}
				<View style={styles.buttons}>
					<Button
						title={ONBOARDING_COPY.back}
						kind="plain"
						size="sm"
						disabled={busy || index === 0}
						onPress={() => {
							setError(null);
							go(index - 1);
						}}
						testID="onboarding-back"
					/>
					<View style={styles.grow} />
					<Button
						title={ONBOARDING_COPY.skip}
						kind="plain"
						size="sm"
						disabled={busy}
						onPress={() => void complete("skipped")}
						testID="onboarding-skip"
					/>
					<Button
						title={primary}
						size="sm"
						disabled={busy || !allowed}
						onPress={() => void complete("done")}
						testID="onboarding-next"
					/>
				</View>
			</View>
		</SafeAreaView>
	);
}

const styles = StyleSheet.create({
	screen: { flex: 1 },
	scroll: { padding: SPACE.lg, gap: SPACE.lg },
	header: { gap: SPACE.sm },
	step: { ...TYPE.xs, fontFamily: FONT.ui },
	bars: { flexDirection: "row", gap: SPACE.xs },
	bar: { flex: 1, height: 4, borderRadius: 2 },
	body: { gap: SPACE.md },
	footer: {
		gap: SPACE.sm,
		paddingHorizontal: SPACE.lg,
		paddingTop: SPACE.md,
		borderTopWidth: StyleSheet.hairlineWidth,
	},
	buttons: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
	grow: { flex: 1 },
});
