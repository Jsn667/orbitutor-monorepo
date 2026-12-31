"use client";

import { useState, type ReactElement, type ReactNode } from "react";
import { useCapabilities } from "./capabilities";
import { keptInTrash, LESSON_BUSY } from "./delete-session-dialog";
import { HostDialog } from "./host-dialog";
import type { SourceDirectory, SourceEntry, SourceFolder } from "@orbitutor/core";

export function DeleteSourceBody({ sources, folders, deleteSessions, onDeleteSessions, busy, failure, onClose, onRun, renderFrame }: {
	sources: SourceEntry[]; folders: SourceFolder[]; deleteSessions: boolean; onDeleteSessions: (checked: boolean) => void;
	busy: boolean; failure: string; onClose: () => void; onRun: () => void;
	renderFrame?: (frame: ReactElement<{ children: ReactNode }>) => ReactNode;
}) {
	const hasTrash = useCapabilities().trash === "on";
	const chats = sources.filter((s) => s.kind === "chat");
	const names = [...sources.map((s) => s.label ?? s.id), ...folders.map((f) => f.name)];
	const frame = <div role="dialog" aria-modal="true" aria-label="Delete sources" data-testid="delete-source-dialog"
		onClick={(e) => e.stopPropagation()} className="w-[32rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 shadow-xl">
		<h2 className="text-sm font-semibold text-destructive">Delete selected sources and folders?</h2>
		<p className="mt-1.5 font-mono text-sm" data-testid="source-deletion-names">{names.slice(0, 8).join(", ")}{names.length > 8 ? `, and ${names.length - 8} more` : ""}</p>
		{sources.length > 0 && <p className="mt-2 text-sm text-muted-foreground" data-testid="source-deletion-contributions">
			Removes these sources’ contributions to propositions and reasoning chains. Knowledge supported by other sources survives; knowledge supported only by these sources is removed.
		</p>}
		<p className="mt-2 text-xs text-muted-foreground">Imported source records are removed, but original files on disk are never changed. Selected folders are removed only when empty; folders needed by kept sessions remain.</p>
		{chats.length > 0 && <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/60 px-4 py-3">
			<input type="checkbox" data-testid="delete-source-sessions" checked={deleteSessions} disabled={busy}
				onChange={(e) => onDeleteSessions(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-primary" />
			<span className="min-w-0"><span className="block text-sm">Also delete the {chats.length} selected {chats.length === 1 ? "session" : "sessions"}</span>
				<span className="mt-1 block text-xs text-muted-foreground">Unchecked, conversations stay in their current folders and can be extracted again. Either way, their graph contributions and extraction coverage are cleared. Checking this also {hasTrash ? `removes these sessions${keptInTrash("them")}` : "permanently deletes their messages and background jobs."}</span>
			</span>
		</label>}
		{failure && <p role="alert" data-testid="source-delete-failure" className="mt-3 text-xs text-foreground">{failure}</p>}
		<div className="mt-4 flex justify-end gap-2">
			<button type="button" data-testid="source-delete-cancel" disabled={busy} onClick={onClose} className="rounded-sm px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40">Cancel</button>
			<button type="button" data-testid="source-delete-confirm" disabled={busy} onClick={onRun} className="rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-xs text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-40">{busy ? "Deleting…" : failure ? "Try again" : "Delete"}</button>
		</div>
	</div>;
	return renderFrame ? renderFrame(frame) : frame;
}

interface SourceSelection { sources: SourceEntry[]; folders: SourceFolder[] }
/**
 * Deletes the sources that the dialog shows. When a lesson has another version
 * now, nothing is deleted: `onChanged` gets the same sources as they are now, for the next try.
 */
export async function requestSourceDeletion({ sources, folders }: SourceSelection, deleteSessions: boolean, onChanged: (sources: SourceEntry[]) => void): Promise<SourceDirectory & { graphRevision?: number }> {
	const ids = sources.map((s) => s.id);
	const versionKeys = Object.fromEntries(sources.flatMap((s) => (s.versionKey === undefined ? [] : [[s.id, s.versionKey]])));
	const response = await fetch("/api/graph/sources", { method: "DELETE", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ sourceIds: ids, folderIds: folders.map((f) => f.id), deleteSessions, ...(Object.keys(versionKeys).length > 0 ? { versionKeys } : {}) }) });
	const body = await response.json();
	if (response.ok) return body;
	if (body.code === LESSON_BUSY) {
		const now = await fetch("/api/graph/sources", { cache: "no-store" }).then((read) => read.json() as Promise<Partial<SourceDirectory>>).catch(() => null);
		if (now?.sources) onChanged(now.sources.filter((s) => ids.includes(s.id)));
	}
	throw new Error(typeof body.error === "string" ? body.error : "Could not delete sources.");
}

interface DeleteSourceDialogProps {
	sources: SourceEntry[]; folders: SourceFolder[]; onDelete: (deleteSessions: boolean) => Promise<void>; onClose: () => void;
}
/** The content is mounted only while the dialog is open, so each one starts with a clean state. */
export function DeleteSourceDialog({ open, ...props }: DeleteSourceDialogProps & { open: boolean }) {
	return open && <OpenDialog {...props} />;
}

function OpenDialog({ sources, folders, onDelete, onClose }: DeleteSourceDialogProps) {
	const [deleteSessions, setDeleteSessions] = useState(false), [busy, setBusy] = useState(false), [failure, setFailure] = useState("");
	const run = async () => {
		if (busy) return;
		setBusy(true); setFailure("");
		try { await onDelete(deleteSessions); onClose(); }
		catch (error) { setFailure(error instanceof Error ? error.message : String(error)); }
		finally { setBusy(false); }
	};
	return <DeleteSourceBody sources={sources} folders={folders} deleteSessions={deleteSessions} onDeleteSessions={setDeleteSessions}
		busy={busy} failure={failure} onClose={onClose} onRun={() => { void run(); }}
		renderFrame={(frame) => <HostDialog open frame={frame} onClose={() => {
			if (busy) return "blocked";
			onClose(); return "closed";
		}} backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80" }}>{frame.props.children}</HostDialog>} />;
}
