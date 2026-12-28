/**
 * The cards of the assistants in a lesson (issue 12 F1): the desktop's
 * dispatch card and research line (packages/ui components/artifacts/
 * dispatch-card.tsx, steer-card.tsx). A card shows what the assistant does
 * now, or how it ended. It never shows the text of an error.
 */
import { router } from "expo-router";
import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useState,
	type ComponentProps,
	type ReactNode,
} from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import {
	ASSISTANT_NAMES,
	assistantState,
	type AssistantKind,
	type AssistantRows,
	type AssistantState,
} from "@/lib/assistants";
import { useMode } from "@/lib/flags-context";
import { useEventHub } from "@/lib/server-events-context";
import type { JobRecord } from "@/lib/shared";
import { userMessage } from "@/lib/user-error";

import { ArtifactActionsProvider } from "./artifact-card";
import { Markdown } from "./markdown";
import { SPACE } from "./spacing";
import { Button, ErrorText, FONT, Icon, Spinner, TYPE, usePalette } from "./ui";

const JobsContext = createContext<readonly JobRecord[]>([]);
/** Ends the work of an assistant. False when it did not. */
const EndContext = createContext<(jobId: string) => Promise<boolean>>(async () => false);
/** The desktop's wait before it reads the jobs again. */
const READ_AFTER_MS = 100;

/** The jobs of one session: read at the start, and after each change. */
function useJobs(chatId: string, doFetch: typeof globalThis.fetch): readonly JobRecord[] {
	const hub = useEventHub();
	const [jobs, setJobs] = useState<readonly JobRecord[]>([]);
	useEffect(() => {
		let live = true;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const read = () => {
			timer = undefined;
			doFetch(`/api/jobs?chatId=${encodeURIComponent(chatId)}`)
				.then(async (res) => {
					const body = res.ok ? ((await res.json()) as { jobs?: JobRecord[] }) : null;
					if (live && Array.isArray(body?.jobs)) setJobs(body.jobs);
				})
				// The next change or connection reads them again.
				.catch(() => {});
		};
		const soon = () => void (timer ??= setTimeout(read, READ_AFTER_MS));
		read();
		const stops = [
			hub.subscribe("jobs-changed", (p) => {
				if (p.chatId === chatId) soon();
			}),
			hub.onResync(soon),
		];
		return () => {
			live = false;
			clearTimeout(timer);
			for (const stop of stops) stop();
		};
	}, [chatId, doFetch, hub]);
	return jobs;
}

/** What the rows of a lesson need: its jobs, and the actions of the figures and demos. */
export function LessonProvider({
	value,
	children,
}: ComponentProps<typeof ArtifactActionsProvider> & { children: ReactNode }) {
	const jobs = useJobs(value.chatId, value.fetch);
	const { fetch: doFetch } = value;
	const end = useCallback(
		async (id: string) => {
			try {
				const res = await doFetch("/api/activity/abort", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ kind: "job", id }),
				});
				// 404 and 409: the work ended already. The next read of the jobs shows it.
				return res.ok || res.status === 404 || res.status === 409;
			} catch {
				return false;
			}
		},
		[doFetch],
	);
	return (
		<JobsContext value={jobs}>
			<EndContext value={end}>
				<ArtifactActionsProvider value={value}>{children}</ArtifactActionsProvider>
			</EndContext>
		</JobsContext>
	);
}

/** The seconds since a time. It counts while the card is on the screen. */
function Seconds({ since }: { since: string }) {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	return ` · ${Math.max(0, Math.round((now - Date.parse(since)) / 1000))}s`;
}

const NOT_ENDED = userMessage("Abort failed. Try again.");
/** The accessibility text sizes of iOS start above this. A row then has no space for a text and a button. */
const LARGE_TEXT = 1.5;
const END_TEXT: Record<Exclude<AssistantState, "running">, string> = {
	finished: "finished",
	failed: "failed",
	setup: "needs model setup",
	aborted: "aborted by the learner",
};
const END_ICON = {
	finished: "checkmark",
	failed: "xmark",
	setup: "gearshape",
	aborted: "xmark",
} as const;

export function AssistantCard({ row }: { row: Extract<AssistantRows, { kind: "assistant" }> }) {
	const c = usePalette();
	const { fontScale } = useWindowDimensions();
	const onPhone = useMode() === "onPhone";
	const jobs = useContext(JobsContext);
	const job = row.toolCallId ? jobs.find((j) => j.toolCallId === row.toolCallId) : undefined;
	const state = assistantState(job, row.end);
	const name = ASSISTANT_NAMES[row.what];
	const testID = `assistant-${row.id}`;
	if (state === "running") return <RunningCard job={job} name={name} testID={testID} />;
	const setup = state === "setup" && onPhone;
	const stacked = setup && fontScale > LARGE_TEXT;
	return (
		<View style={stacked ? styles.stack : styles.line} testID={testID}>
			<View style={[styles.line, !stacked && styles.shrink]}>
				<Icon name={END_ICON[state]} size={12} color={c.muted} />
				<Text style={[styles.text, styles.shrink, { color: c.muted }]}>
					{`${name} ${END_TEXT[state]}`}
				</Text>
			</View>
			{setup ? (
				<Button
					title="Set up models"
					kind="plain"
					size="sm"
					onPress={() => router.push("/setup-models")}
					testID={`${testID}-setup`}
				/>
			) : null}
		</View>
	);
}

/** What an assistant does now, with the desktop's END control (packages/ui activity-dock.tsx). */
function RunningCard({ job, name, testID }: { job?: JobRecord; name: string; testID: string }) {
	const c = usePalette();
	const end = useContext(EndContext);
	const [state, setState] = useState<"stopping" | "failed" | null>(null);
	const stopping = state === "stopping";
	const text = [styles.text, { color: c.muted }];
	return (
		<View style={[styles.card, { borderColor: c.line, backgroundColor: c.panel }]} testID={testID}>
			<View style={styles.line}>
				<View style={styles.work}>
					<View style={styles.line}>
						<Spinner color={c.muted} />
						<Text style={[...text, styles.shrink]}>
							{name}
							{job ? <Seconds since={job.createdAt} /> : null}
						</Text>
					</View>
					<Text style={text} numberOfLines={1}>
						{job?.activity || "Dispatched…"}
					</Text>
				</View>
				{job ? (
					<Pressable
						onPress={() => {
							setState("stopping");
							void end(job.id).then((ok) => setState(ok ? "stopping" : "failed"));
						}}
						disabled={stopping}
						style={styles.end}
						accessibilityRole="button"
						accessibilityLabel={`End ${name}`}
						accessibilityState={{ disabled: stopping, busy: stopping }}
						testID={`end-${job.id}`}
					>
						<Icon name="square.fill" size={12} color={stopping ? c.line : c.muted} />
					</Pressable>
				) : null}
			</View>
			{job && state === "failed" ? (
				<ErrorText testID={`end-${job.id}-error`}>{NOT_ENDED}</ErrorText>
			) : null}
		</View>
	);
}

/** One quiet line: a stopped assistant, or research with no result. */
function Line({ children, testID }: { children: string; testID: string }) {
	const c = usePalette();
	return (
		<View style={styles.line} testID={testID}>
			<Icon name="xmark" size={12} color={c.muted} />
			<Text style={[styles.text, styles.shrink, { color: c.muted }]}>{children}</Text>
		</View>
	);
}

const nameOf = (what: AssistantKind | null) => (what ? ASSISTANT_NAMES[what] : "Assistant");

/** "Research complete · 3 sources". A tap opens the brief. */
function ResearchLine({ row }: { row: Extract<AssistantRows, { kind: "research" }> }) {
	const c = usePalette();
	const [open, setOpen] = useState(false);
	const count = row.sources ? ` · ${row.sources} source${row.sources === 1 ? "" : "s"}` : "";
	return (
		<View style={styles.brief}>
			<Pressable
				style={styles.line}
				onPress={() => setOpen(!open)}
				hitSlop={SPACE.sm}
				accessibilityRole="button"
				accessibilityState={{ expanded: open }}
				testID={`research-${row.id}`}
			>
				<Text style={[styles.text, styles.shrink, { color: c.muted }]}>
					{`Research complete${count} ${open ? "▾" : "▸"}`}
				</Text>
			</Pressable>
			{open ? (
				<View style={[styles.card, { borderColor: c.line, backgroundColor: c.panel }]}>
					<Markdown text={row.brief} compact style={[styles.prose, { color: c.text }]} />
				</View>
			) : null}
		</View>
	);
}

export function AssistantRow({ row }: { row: AssistantRows }) {
	switch (row.kind) {
		case "assistant":
			return <AssistantCard row={row} />;
		case "assistant-aborted":
			return (
				<Line testID={`assistant-${row.id}`}>{`${nameOf(row.what)} aborted by the learner`}</Line>
			);
		case "research":
			return <ResearchLine row={row} />;
		case "research-failed":
			return <Line testID={`research-${row.id}`}>No research result</Line>;
	}
}

const styles = StyleSheet.create({
	card: { borderWidth: 1, borderRadius: 16, padding: SPACE.lg, gap: SPACE.xs },
	line: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
	brief: { gap: SPACE.sm },
	text: { ...TYPE.sm, fontFamily: FONT.ui },
	shrink: { flexShrink: 1 },
	stack: { gap: SPACE.xs, alignItems: "flex-start" },
	work: { flex: 1, gap: SPACE.xs },
	/** The smallest touch area of iOS. */
	end: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
	prose: { ...TYPE.base, fontFamily: FONT.prose },
});
