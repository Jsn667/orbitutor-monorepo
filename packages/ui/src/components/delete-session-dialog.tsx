"use client";

import { useState, type ReactElement, type ReactNode } from "react";
import { useCapabilities } from "#ui/components/capabilities.tsx";
import { HostDialog } from "#ui/components/host-dialog.tsx";
import type { ChatDeleteMode, ChatListItem, FolderDeletionScope } from "@orbitutor/core";

/** The graph-traces checkbox copy (owner, 2026-09-24 flow rework — was
 *  the delete-nodes option's body in the two-button design): the
 *  graph-touching consequence says so, shared-topic survival included.
 *  Exported pure for render pins: the copy is design, not implementation. */
export const TRACES_COPY = {
	testid: "delete-traces",
	checkbox: "delete-traces-checkbox",
	title: "Also remove its graph traces",
	body: "This session’s topics, links, and events leave the graph too. Topics other sessions or imported notes also cover survive; topics only this session created are removed entirely.",
};

export interface DeleteDialogCopy {
	label: string;
	testid: string;
	heading: string;
	/** For an app where a delete is final. */
	body: string;
	/** For an app with a Trash (the capability `trash`, ADR 0005). */
	trashBody: string;
	/** Null: nothing here has graph traces. */
	traces: { title: string; body: string } | null;
}

/** What the Trash does with deleted sessions. The learner cannot open it in this version. */
export const keptInTrash = (what: string, it = "them") =>
	` from your lists. OrbiTutor keeps ${what} on this computer for 30 days of use, and then erases ${it}. You cannot restore ${it} in this version.`;

export const SESSION_DELETE_COPY: DeleteDialogCopy = {
	label: "Delete session",
	testid: "delete-session-dialog",
	heading: "Delete session?",
	body: "This permanently removes the session — its messages, background jobs, and extraction records. Everything it added to the graph stays unless you check below. This cannot be undone.",
	trashBody: `This removes the session${keptInTrash("it", "it")} Everything it added to the graph stays unless you check below.`,
	traces: TRACES_COPY,
};

type DeletedChat = Pick<ChatListItem, "id" | "title" | "versionKey">;
/** The code for "this lesson has another version now". Nothing was deleted. */
export const LESSON_BUSY = "lesson_busy";
/** The lesson as it is now, for a new try after `LESSON_BUSY`. Undefined: not known. */
const lessonNow = async (id: string): Promise<DeletedChat | undefined> => {
	const list = (await (await fetch("/api/chats", { cache: "no-store" })).json()) as { chats?: DeletedChat[] };
	return list.chats?.find((chat) => chat.id === id);
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The folder Delete's wording (owner, 2026-11-18): the session dialog's
 *  shape, plural, saying what goes and where notes move. With no session
 *  inside, the parts about sessions are not there. */
export function folderDeleteCopy(input: { sessions: number; subfolders: number; notes: number; parentName: string | null }): DeleteDialogCopy {
	const what = [
		...(input.sessions ? [count(input.sessions, "session", "sessions")] : []),
		...(input.subfolders ? [count(input.subfolders, "subfolder", "subfolders")] : []),
	].join(" and ");
	const notes = input.notes
		? ` ${count(input.notes, "imported notes file", "imported notes files")} inside ${input.notes === 1 ? "moves" : "move"} to ${input.parentName === null ? "the top level" : `“${input.parentName}”`}.`
		: "";
	const names = { label: "Delete folder", testid: "delete-folder-dialog", heading: "Delete folder?" };
	if (input.sessions === 0) {
		const folder = `the folder${what && ` and the ${what} inside`}.${notes}`;
		return { ...names, body: `This permanently removes ${folder} This cannot be undone.`, trashBody: `This removes ${folder}`, traces: null };
	}
	return {
		...names,
		body: `This permanently removes the folder and the ${what} inside — the sessions’ messages, background jobs, and extraction records. Everything they added to the graph stays unless you check below.${notes} This cannot be undone.`,
		trashBody: `This removes the folder and the ${what} inside${keptInTrash("the sessions")} Everything they added to the graph stays unless you check below.${notes}`,
		traces: {
			title: "Also remove their graph traces",
			body: "These sessions’ topics, links, and events leave the graph too. Topics other sessions or imported notes also cover survive; topics only these sessions created are removed entirely.",
		},
	};
}

/**
 * Session deletion (wave 6 chunk A; owner flow rework 2026-09-24) — THE
 * destructive-confirmation surface, portaled z-50 like the setup dialog,
 * now in the node dialog's shape (the two must read as one design):
 *
 *   - red title "Delete session?" in the abort-turn look (owner, 2026-10-13
 *     polish: text-sm font-semibold JetBrains Mono via the UI default —
 *     the serif display title is gone), the session name below it in
 *     JetBrains Mono at normal text-sm size (was sized-up text-lg), no
 *     code-block chrome;
 *   - ONE unchecked-by-default checkbox "Also remove its graph traces"
 *     (unchecked = preserve-graph: the session record, its jobs, and its
 *     extraction bookkeeping die; the graph keeps every contribution.
 *     checked = delete-nodes: the session's ledger traces go too);
 *   - a bottom row Cancel + destructive-red Delete, exactly the node
 *     dialog's pair.
 *
 * Retryable failures render honestly with a Try-again: 409 turn_in_flight /
 * jobs_running ("wait for running work") and 503 extraction_winding_down
 * ("in a moment") both clear on their own — the server's error line is
 * already written for the user; we show it verbatim. Try-again is just
 * Delete pressed again — the mode re-derives from the checkbox.
 */
export function DeleteSessionDialog({
	chat,
	onClose,
	onDeleted,
}: {
	/** The session up for deletion; null = closed. */
	chat: DeletedChat | null;
	onClose: () => void;
	/** Success path — the sidebar owns navigation + list patching. */
	onDeleted: (id: string, mode: ChatDeleteMode, graphRevision: number) => void;
}) {
	return chat && <DeleteDialog key={chat.id} chat={chat} path="chats" onClose={onClose} onDone={(body, mode) => onDeleted(chat.id, mode, body.graphRevision ?? 0)} />;
}

/** The sidebar's folder Delete, on the session dialog's surface: the same
 *  unchecked traces box, the same retryable-failure line. */
export function DeleteFolderDialog({
	folder,
	onClose,
	onDeleted,
	onStale,
}: {
	folder: { id: string; name: string; copy: DeleteDialogCopy; scope: FolderDeletionScope } | null;
	onStale: (message: string) => void;
	onClose: () => void;
	onDeleted: (result: { deletedChatIds: string[]; graphRevision: number }) => void;
}) {
	return folder && <DeleteDialog key={folder.id} chat={{ id: folder.id, title: folder.name }} path="graph/sources/folders" copy={folder.copy} scope={folder.scope} onClose={onClose} onStale={onStale}
		onDone={(body) => onDeleted({ deletedChatIds: body.deletedChatIds ?? [], graphRevision: body.graphRevision ?? 0 })} />;
}

interface DeleteAnswer { error?: string; code?: string; graphRevision?: number; deletedChatIds?: string[] }

/** The state and the request of both dialogs. It is mounted only while the dialog is open, so each one starts with a clean state. */
function DeleteDialog({ chat: selected, path, copy, scope, onClose, onDone, onStale }: {
	chat: DeletedChat;
	/** The route, before the id. */
	path: string;
	copy?: DeleteDialogCopy;
	scope?: FolderDeletionScope;
	onClose: () => void;
	onDone: (body: DeleteAnswer, mode: ChatDeleteMode) => void;
	/** The folder is not the one that the learner reviewed. */
	onStale?: (message: string) => void;
}) {
	// A press deletes only the version that the dialog shows.
	const [chat, setChat] = useState<DeletedChat>(selected);
	const [traces, setTraces] = useState(false);
	const [busy, setBusy] = useState(false);
	// Retry IS pressing Delete again: the mode always derives from the
	// checkbox's current state (a toggle between failure and retry is a
	// change of intent, honored as such — the checkbox is disabled while
	// busy, so no mid-flight switches).
	const [failure, setFailure] = useState<{ error: string } | null>(null);
	const fail = (error: string) => {
		setFailure({ error });
		setBusy(false);
	};

	const run = async () => {
		if (busy) return;
		const mode: ChatDeleteMode = traces ? "delete-nodes" : "preserve-graph";
		setBusy(true);
		setFailure(null);
		try {
			const res = await fetch(`/api/${path}/${encodeURIComponent(chat.id)}?mode=${mode}${chat.versionKey === undefined ? "" : `&version=${chat.versionKey}`}`, {
				method: "DELETE",
				...(scope ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(scope) } : {}),
			});
			const body = (await res.json()) as DeleteAnswer;
			if (onStale && (body.code === "folder_scope_changed" || body.code === "not_found")) {
				onStale(body.error ?? "This folder changed. Nothing was deleted.");
				return;
			}
			if (body.code === LESSON_BUSY) setChat((await lessonNow(chat.id).catch(() => undefined)) ?? chat);
			if (!res.ok) {
				// 409 (turn/jobs running) and 503 (extraction winding down) are
				// both retryable — keep the dialog open, show the server's line.
				fail(body.error ?? `Delete failed (${res.status})`);
				return;
			}
			onDone(body, mode);
		} catch {
			fail("Delete failed — network error. Try again.");
		}
	};

	return <DeleteSessionBody
				chat={chat}
				copy={copy}
				traces={traces}
				busy={busy}
				failure={failure}
				onTraces={setTraces}
				onClose={onClose}
				onRun={() => void run()}
				renderFrame={(frame) => <HostDialog open frame={frame} onClose={() => {
					if (busy) return "blocked";
					onClose(); return "closed";
				}} backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}>{frame.props.children}</HostDialog>}
			/>;
}

/** The dialog's pure body — exported for SSR pins (the settings-dialog /
 *  node-dialog body pattern). The wrapper owns state + effects + portal. */
export function DeleteSessionBody({
	chat,
	traces,
	busy,
	failure,
	onTraces,
	onClose,
	onRun,
	renderFrame,
	copy = SESSION_DELETE_COPY,
}: {
	chat: Pick<ChatListItem, "id" | "title">;
	/** The graph-traces checkbox — unchecked by default (preserve-graph). */
	traces: boolean;
	busy: boolean;
	failure: { code?: string; error: string } | null;
	onTraces: (next: boolean) => void;
	onClose: () => void;
	onRun: () => void;
	renderFrame?: (frame: ReactElement<{ children: ReactNode }>) => ReactNode;
	/** The wording; the folder Delete reuses this exact surface. */
	copy?: DeleteDialogCopy;
}) {
	const hasTrash = useCapabilities().trash === "on";
	const frame = (
		<div
			role="dialog"
			aria-modal="true"
			aria-label={copy.label}
			data-testid={copy.testid}
			onClick={(e) => e.stopPropagation()}
			className="w-[32rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 shadow-xl"
		>
			<h2 className="text-sm font-semibold text-destructive">{copy.heading}</h2>
			{/* The session name below the title in JetBrains Mono (owner,
			    2026-09-24): no code-block chrome — the font already says
			    code. Owner, 2026-10-13 polish: normal text-sm size (was
			    sized-up text-lg), still white. Same shape as the node
			    dialog. */}
			<div className="mt-1.5">
				<code data-testid="session-name-code" className="font-mono text-sm text-foreground">
					{chat.title}
				</code>
			</div>
			<p className="mt-2 text-sm text-muted-foreground">{hasTrash ? copy.trashBody : copy.body}</p>
			{copy.traces && (
				<label
					data-testid={TRACES_COPY.testid}
					className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/60 px-4 py-3"
				>
					<input
						type="checkbox"
						data-testid={TRACES_COPY.checkbox}
						checked={traces}
						onChange={(e) => onTraces(e.target.checked)}
						disabled={busy}
						className="mt-0.5 size-4 shrink-0 accent-primary"
					/>
					<span className="min-w-0">
						<span className="block text-sm text-foreground">{copy.traces.title}</span>
						<span className="mt-1 block text-xs text-muted-foreground">{copy.traces.body}</span>
					</span>
				</label>
			)}
			{failure && (
				<div
					role="alert"
					data-testid="delete-failure"
					className="mt-3 rounded-sm border border-border/60 px-3 py-2 text-xs"
				>
					<span className="text-foreground">{failure.error}</span>
					<button
						type="button"
						data-testid="delete-retry"
						onClick={onRun}
						disabled={busy}
						className="ml-3 text-xs text-foreground underline-offset-2 hover:underline disabled:opacity-40"
					>
						Try again
					</button>
				</div>
			)}
			{/* The node dialog's exact bottom row: quiet Cancel, destructive
			    red Delete (border + text, fill on hover — the app's
			    established destructive pair). */}
			<div className="mt-4 flex justify-end gap-2">
				<button
					type="button"
					data-testid="delete-cancel"
					onClick={onClose}
					disabled={busy}
					className="rounded-sm px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
				>
					Cancel
				</button>
				<button
					type="button"
					data-testid="delete-confirm"
					onClick={onRun}
					disabled={busy}
					className="rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-xs text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-40"
				>
					{busy ? "Deleting…" : "Delete"}
				</button>
			</div>
		</div>
	);
	return renderFrame ? renderFrame(frame) : frame;
}
