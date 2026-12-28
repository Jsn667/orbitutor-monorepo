"use client";

import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { DownloadIcon } from "lucide-react";
import { Toggle } from "#ui/components/settings/controls.tsx";
import { InvertDiscIcon } from "#ui/components/artifacts/invert-disc.tsx";
import { ChatActionsContext } from "#ui/components/chat.tsx";
import { downloadFile, slugFilename } from "#ui/components/artifacts/download.ts";
import { DispatchCard } from "#ui/components/artifacts/dispatch-card.tsx";
import { demoSandboxPage, type ArtifactPartProps, type DemoResult } from "@orbitutor/core";

/**
 * Demo artifact card (W6): while the part is input-available, a job activity
 * card (the chat view's jobs feed — the job-card idiom); when output-available, the demo
 * runs in a SANDBOXED iframe (sandbox="allow-scripts", no allow-same-origin →
 * no access to app storage/cookies/DOM).
 *
 * The frame shows the page of @orbitutor/core/demo-sandbox: it blocks the
 * network and puts the bridge script before the demo's own code. The bridge
 * sends {type:"demo-resize",height} (the card sizes the iframe),
 * {type:"demo-error",message} (error chip on the card, with a "Send to
 * teacher" button that feeds the error back into the lesson — the fix loop),
 * {type:"demo-blocked",message?} (the same chip, with a plain explanation: the
 * network block broke the demo) and {type:"demo-partial"} (a small line: the
 * demo runs, and the block stopped a part of it, with the same button).
 *
 * Bridge message handling is a pure function (reduceDemoBridgeState) so
 * tests cover it without a DOM.
 */

// ─── message handling (pure, testable) ───────────────────

export interface DemoBridgeState {
	height: number | null;
	error: string | null;
	/** The network block broke the demo. */
	blocked: boolean;
	/** The network block stopped a part of a demo that runs. */
	partial: boolean;
}

export const INITIAL_DEMO_BRIDGE_STATE: DemoBridgeState = { height: null, error: null, blocked: false, partial: false };

const MIN_HEIGHT = 80;
const MAX_HEIGHT = 2400;
/** The demo writes this text, and the teacher reads it. The phone has the same limit. */
const MAX_ERROR_CHARS = 500;

/** Pure reducer over incoming postMessage data. */
export function reduceDemoBridgeState(state: DemoBridgeState, data: unknown): DemoBridgeState {
	if (typeof data !== "object" || data === null) return state;
	const message = data as { type?: unknown; height?: unknown; message?: unknown };
	if (message.type === "demo-resize") {
		if (typeof message.height !== "number" || !Number.isFinite(message.height) || message.height <= 0) return state;
		const height = Math.min(Math.max(Math.round(message.height), MIN_HEIGHT), MAX_HEIGHT);
		return height === state.height ? state : { ...state, height };
	}
	if (message.type === "demo-partial") return state.partial ? state : { ...state, partial: true };
	// The card shows the same text for a blocked demo, so its hidden text must not change.
	if (state.blocked) return state;
	// One line with no quotes and no control characters: the message to the teacher quotes it.
	const text = typeof message.message === "string"
		? message.message.replace(/[\s\p{C}]+/gu, " ").replace(/"/g, "'").trim().slice(0, MAX_ERROR_CHARS) || null
		: null;
	if (message.type === "demo-error") {
		const error = text ?? "unknown error";
		return error === state.error ? state : { ...state, error };
	}
	if (message.type === "demo-blocked") return { ...state, blocked: true, error: text ?? state.error };
	return state;
}

// ─── the demo card ──────────────────────────────────────────────────────────

/** The demo tool-call box: the part's output is the dispatch ack — the box
 * is the DispatchCard (live status via the chat view's jobs feed). The demo
 * itself renders from the steer message via DemoOutputCard. */
export function DemoCard({ part }: ArtifactPartProps) {
	if (part.state !== "output-available") return null;
	return <DispatchCard toolCallId={part.toolCallId} kind="demo" />;
}

/** The demo artifact — exported: the steer card renders the delivered
 *  result. `messageId` + `initialInverted` carry the PERSISTED invert
 *  switch (details.ui.inverted via the artifact-ui route, owner 2026-10-07). */
export function DemoOutputCard({
	output,
	messageId,
	initialInverted = false,
}: {
	output: unknown;
	messageId?: string;
	initialInverted?: boolean;
}) {
	const result = output as DemoResult | undefined;
	if (!result || typeof result.html !== "string" || typeof result.title !== "string") {
		return (
			<div className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
				Demo completed, but the result could not be displayed.
			</div>
		);
	}
	const failed = result.html.length === 0;
	// The notes have technical text for the teacher and the job record.
	if (failed) {
		return (
			<div className="rounded-xl border bg-card p-4 text-card-foreground" data-testid="demo-card-failed">
				<div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
					Interactive demo
					<span className="rounded bg-error/15 px-1.5 py-0.5 text-error">failed</span>
				</div>
				<p className="mt-2 text-sm text-muted-foreground">The demo could not be built.</p>
			</div>
		);
	}
	return (
		<DemoFrame title={result.title} html={result.html} messageId={messageId} initialInverted={initialInverted} />
	);
}

function DemoFrame({
	title,
	html,
	messageId,
	initialInverted = false,
}: {
	title: string;
	html: string;
	messageId?: string;
	initialInverted?: boolean;
}) {
	const actions = useContext(ChatActionsContext);
	const iframeRef = useRef<HTMLIFrameElement | null>(null);
	const [state, setState] = useState<DemoBridgeState>(INITIAL_DEMO_BRIDGE_STATE);
	// Brightness inversion (owner, 2026-10-07): the switch state PERSISTS on
	// the steer record (details.ui.inverted) — seeded here, written through
	// the silent artifact-ui route on toggle. Without a chat page (tests,
	// previews) the toggle stays local-only. The filter rides the iframe
	// element, which carries the card's white backing, so one filter flips
	// page + content together while hue-rotate(180deg) undoes invert's hue
	// flip.
	const [inverted, setInverted] = useState(initialInverted);
	const toggleInverted = (next: boolean) => {
		setInverted(next);
		if (!actions?.chatId || !messageId) return;
		void fetch(`/api/chats/${actions.chatId}/artifact-ui`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ input: { messageId, inverted: next } }),
		}).catch(() => {});
	};
	const srcDoc = useMemo(() => demoSandboxPage(html), [html]);

	useEffect(() => {
		const onMessage = (event: MessageEvent) => {
			// Only messages from THIS demo's iframe (the sandbox gives it an
			// opaque origin; the window reference still matches).
			if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
			setState((prev) => reduceDemoBridgeState(prev, event.data));
		};
		window.addEventListener("message", onMessage);
		// The demo of a server-rendered page can run before this listener is on.
		iframeRef.current?.contentWindow?.postMessage({ type: "demo-hello" }, "*");
		return () => window.removeEventListener("message", onMessage);
	}, []);

	return (
		<div className="rounded-xl border bg-card p-4 text-card-foreground" data-testid="demo-card">
			{/* Caption header (owner, 2026-10-07): kind label + title in the
			   label's size/tracking (title normal-case, foreground) — the
			   figure card's grammar plus a name. Switch + download far right. */}
			<div className="flex items-center justify-between gap-2">
				<div className="flex min-w-0 items-baseline gap-2">
					<span className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">
						interactive demo
					</span>
					<span className="truncate text-xs font-medium tracking-wide text-foreground">{title}</span>
				</div>
				<div className="flex shrink-0 items-center gap-1.5">
					<Toggle
						checked={inverted}
						onChange={toggleInverted}
						label="Invert demo brightness"
						title="Invert colors"
						discIcon={<InvertDiscIcon className="size-3" />}
					/>
					<button
						type="button"
						aria-label="Download demo as HTML"
						title="Download as HTML"
						onClick={() => downloadFile(`${slugFilename(title)}.html`, html, "text/html")}
						data-testid="demo-download"
						className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<DownloadIcon className="size-3.5" />
					</button>
				</div>
			</div>
			<DemoProblem title={title} state={state} send={actions?.sendText} />
			<iframe
				ref={iframeRef}
				title={title}
				// allow-scripts ONLY — no allow-same-origin: the demo can run code
				// but never touch the app's storage, cookies, or DOM.
				sandbox="allow-scripts"
				srcDoc={srcDoc}
				// scrolling OFF (owner, 2026-10-07): the bridge auto-sizes the
				// iframe to its content, so an internal scrollbar can only appear
				// before the first resize lands — and a scrollable iframe TRAPS
				// the wheel (session scrolling stalls over the demo). With
				// scrolling disabled the wheel chains straight to the session.
				scrolling="no"
				className="mt-2 w-full rounded-lg border bg-white"
				// content-box: the bridge reports the CONTENT height — with the
				// preflight's border-box the 2px border would eat into it and clip
				// the bottom of the demo (smoke finding, 2026-10-07).
				style={{
					height: state.height ?? 360,
					boxSizing: "content-box",
					filter: inverted ? "invert(1) hue-rotate(180deg)" : undefined,
				}}
				data-testid="demo-iframe"
			/>
		</div>
	);
}

/** The text of the card and the first words to the teacher, for each state of a demo that has a problem. */
const PROBLEMS = {
	blocked: [
		"This demo does not work here. It uses something that OrbiTutor blocks for your safety, for example data from the internet.",
		(title: string) => `The demo "${title}" does not work, because it uses`,
	],
	partial: [
		"Some parts of this demo are blocked, for example content from the internet.",
		(title: string) => `Some parts of the demo "${title}" do not work, because they use`,
	],
	error: ["This demo threw an error", (title: string) => `The demo "${title}" threw an error.`],
} as const;

/** The learner can read all text of the demo that the button sends: a blocked demo has it in the tooltip. */
function DemoProblem({ title, state, send }: { title: string; state: DemoBridgeState; send?: (text: string) => void }) {
	const kind = state.blocked ? "blocked" : state.error ? "error" : state.partial ? "partial" : null;
	if (!kind) return null;
	const [text, start] = PROBLEMS[kind];
	const message =
		start(title) +
		(kind === "error" ? "" : " something that OrbiTutor blocks, for example data from the internet. Please build it again with all of its data inside the demo.") +
		(state.error ? ` Text from the demo: "${state.error}"` : "");
	return (
		<div
			className={`mt-2 flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 ${kind === "partial" ? "text-xs text-muted-foreground" : "bg-error/10 text-sm text-error"}`}
			data-testid="demo-error-chip"
		>
			<span className={kind === "error" ? "font-medium" : "min-w-0 flex-1"} title={state.error ?? undefined}>
				{text}
			</span>
			{kind === "error" && <span className="min-w-0 flex-1 truncate font-mono text-xs" title={state.error!}>{state.error}</span>}
			{send && (
				<button
					type="button"
					onClick={() => send(message)}
					className="rounded-md border border-current/40 px-2 py-1 text-xs font-medium hover:bg-error/15"
					data-testid="demo-error-send"
				>
					Send to teacher
				</button>
			)}
		</div>
	);
}
