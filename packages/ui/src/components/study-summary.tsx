"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarDaysIcon } from "lucide-react";
import {
	studyCountRows,
	STUDY_WEEKDAYS,
	calendarDayLabel,
	monthLabel,
	parseStudySummary,
	studyDaysLabel,
	studyLines,
	type StudySummary,
} from "@orbitutor/core";
import { blurAfterPointerClick } from "#ui/components/focus-hygiene.ts";
import { usePopoverDismiss } from "#ui/components/popover-dismiss.ts";
import { INTERACTION_LAYER_Z_BASE } from "#ui/components/host-dialog.tsx";

/**
 * The study summary on the home screen, in the web app on /chat/new (slice
 * L6, docs/practice/PLAN.md 4.9): a quiet pill in the header with the study days of the current run.
 * Its panel shows the rest days, the month calendar in 4 shades and the
 * counts. Calm by design: no loss text, no badge, no notification.
 */

export const STUDY_SUMMARY_ERROR = "The study days could not be read.";

/** The app has no default outline: a control that the Tab key reaches draws its own ring. */
const FOCUS_RING = "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

export type StudySummaryState =
	| { status: "loading" }
	| { status: "error" }
	| { status: "ready"; summary: StudySummary };

/** The route with the IANA time zone name of this device. */
export function studySummaryUrl(timeZone: string): string {
	return `/api/study/summary?tz=${encodeURIComponent(timeZone)}`;
}

function deviceTimeZone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
	} catch {
		return "";
	}
}

/** Read the summary; throws on a refusal or a body that is not a summary. */
export async function readStudySummary(
	fetchImpl: (url: string) => Promise<Response>,
	timeZone: string = deviceTimeZone(),
): Promise<StudySummary> {
	const res = await fetchImpl(studySummaryUrl(timeZone));
	if (!res.ok) throw new Error(`study summary: status ${res.status}`);
	const summary = parseStudySummary(await res.json());
	if (!summary) throw new Error("study summary: the body is not valid");
	return summary;
}

/** A focus within this time of the last read does not read again (the panel open: always reads). */
export const FOCUS_REFRESH_MS = 60_000;

/**
 * Reads the summary when the home screen opens, when the panel opens and
 * when the window gets focus again (at most once a minute while the panel is
 * closed). Only the answer to the latest read is shown.
 */
function useStudySummary(panelOpen: boolean): [StudySummaryState, () => void] {
	const [state, setState] = useState<StudySummaryState>({ status: "loading" });
	const latest = useRef(0);
	const lastRead = useRef(Number.NEGATIVE_INFINITY);
	const openRef = useRef(panelOpen);
	openRef.current = panelOpen;
	const load = useCallback(() => {
		const request = ++latest.current;
		lastRead.current = Date.now();
		readStudySummary((url) => fetch(url))
			.then((summary) => {
				if (request === latest.current) setState({ status: "ready", summary });
			})
			.catch((error: unknown) => {
				console.error("[study summary]", error);
				if (request === latest.current) setState({ status: "error" });
			});
	}, []);
	useEffect(() => {
		const onFocus = () => {
			if (openRef.current || Date.now() - lastRead.current >= FOCUS_REFRESH_MS) load();
		};
		load();
		window.addEventListener("focus", onFocus);
		return () => {
			window.removeEventListener("focus", onFocus);
			latest.current++;
		};
	}, [load]);
	return [state, load];
}

export function StudySummaryPill({ state, open, onToggle }: { state: StudySummaryState; open: boolean; onToggle: () => void }) {
	const label = state.status === "ready" ? studyDaysLabel(state.summary.streak) : "Study days";
	return (
		<button
			type="button"
			aria-expanded={open}
			aria-label={label}
			title={label}
			onClick={(e) => {
				blurAfterPointerClick(e);
				onToggle();
			}}
			className={`flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs tabular-nums transition-colors hover:bg-accent ${FOCUS_RING} ${
				open ? "text-foreground" : "text-muted-foreground hover:text-foreground"
			}`}
		>
			<CalendarDaysIcon aria-hidden="true" className="size-3.5" />
			{/* A narrow home screen (home-chrome.ts) has no room for the words: the graph's buttons are next to it. */}
			<span data-testid="study-summary-pill" className="whitespace-nowrap group-data-short/home:hidden">{label}</span>
			{state.status === "ready" && <span data-testid="study-summary-number" className="hidden group-data-short/home:inline">{state.summary.streak}</span>}
		</button>
	);
}

/** Shade 0 must show on the card in the dark and the light theme (bg-muted does not). */
const SHADE_CLASS = ["bg-foreground/10", "bg-primary/30", "bg-primary/60", "bg-primary"] as const;

function MonthGrid({ summary }: { summary: StudySummary }) {
	const { calendar } = summary;
	return (
		<div>
			<p data-testid="study-month" className="mb-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
				{monthLabel(calendar.month)}
			</p>
			<div className="grid grid-cols-7 gap-1" role="grid" aria-label="Study calendar">
				{STUDY_WEEKDAYS.map((name, i) => (
					<span key={`h${i}`} aria-hidden="true" className="text-center text-[10px] text-muted-foreground">{name}</span>
				))}
				{Array.from({ length: calendar.leadingBlanks }, (_, i) => (
					<span key={`b${i}`} data-testid="study-blank" aria-hidden="true" />
				))}
				{calendar.days.map((day) => (
					<span
						key={day.date}
						role="gridcell"
						data-testid="study-day"
						data-shade={day.shade}
						data-future={day.future}
						aria-label={calendarDayLabel(day)}
						title={calendarDayLabel(day)}
						className={`aspect-square rounded-[3px] ${day.future ? "border border-dashed border-border/60" : SHADE_CLASS[day.shade]} ${
							day.date === summary.today ? "ring-1 ring-foreground/40" : ""
						}`}
					/>
				))}
			</div>
		</div>
	);
}

function Counts({ summary }: { summary: StudySummary }) {
	return (
		<table className="w-full text-[11px] tabular-nums">
			<thead>
				<tr className="text-muted-foreground">
					<th className="text-left font-normal"><span className="sr-only">Count</span></th>
					<th className="text-right font-normal">This week</th>
					<th className="text-right font-normal">In total</th>
				</tr>
			</thead>
			<tbody>
				{studyCountRows(summary.counts).map(({ key, label, week, total }) => (
					<tr key={key} data-testid="study-count">
						<th className="text-left font-normal text-muted-foreground">{label}</th>
						<td className="text-right">{week}</td>
						<td className="text-right">{total}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

export function StudySummaryPanel({ state, onRetry }: { state: StudySummaryState; onRetry: () => void }) {
	return (
		<div data-testid="study-summary-panel" className="max-h-[calc(100dvh-4rem)] w-72 max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-xl border bg-card/95 p-3 text-xs shadow-lg backdrop-blur">
			{state.status === "loading" && <p data-testid="study-loading" className="text-muted-foreground">Loading…</p>}
			{state.status === "error" && (
				<div className="flex items-center justify-between gap-2">
					<p role="alert" className="text-muted-foreground">{STUDY_SUMMARY_ERROR}</p>
					<button type="button" data-testid="study-retry" onClick={onRetry} className={`shrink-0 rounded-md px-2 py-1 text-foreground hover:bg-accent ${FOCUS_RING}`}>
						Try again
					</button>
				</div>
			)}
			{state.status === "ready" && (
				<div className="flex flex-col gap-3">
					<div>
						<p data-testid="study-streak" className="text-sm text-foreground">{studyDaysLabel(state.summary.streak)}</p>
						{studyLines(state.summary).map((line) => (
							<p key={line} data-testid="study-line" className="text-muted-foreground">{line}</p>
						))}
					</div>
					<MonthGrid summary={state.summary} />
					<Counts summary={state.summary} />
				</div>
			)}
		</div>
	);
}

/** The header control: the pill and, when open, the panel under it. */
export function StudySummaryControl() {
	const [open, setOpen] = useState(false);
	const [state, reload] = useStudySummary(open);
	const rootRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const popupLayer = usePopoverDismiss(rootRef, open, () => setOpen(false), { layerRootRef: panelRef });
	return (
		<div ref={rootRef} data-testid="study-summary" className="lh-no-drag pointer-events-auto relative">
			<div className="graph-chrome-fade-in rounded-xl border bg-card/85 px-1 py-[3px] shadow-lg backdrop-blur">
				<StudySummaryPill
					state={state}
					open={open}
					onToggle={() => {
						if (!open) reload();
						setOpen((o) => !o);
					}}
				/>
			</div>
			{open && (
				<div ref={panelRef} style={{ zIndex: INTERACTION_LAYER_Z_BASE + popupLayer.order }} className="absolute left-0 top-full mt-2">
					<StudySummaryPanel state={state} onRetry={reload} />
				</div>
			)}
		</div>
	);
}
