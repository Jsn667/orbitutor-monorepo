"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { folderDeletionScope, type FolderDeletionScope, type SourceDirectory } from "@orbitutor/core";
import { folderDeleteCopy, type DeleteDialogCopy } from "#ui/components/delete-session-dialog.tsx";

export interface FolderUpForDeletion {
	id: string;
	name: string;
	copy: DeleteDialogCopy;
	scope: FolderDeletionScope;
}
const NO_ANSWER = "Could not delete the folder — network error.";
const refusal = (status: number) => `Could not delete the folder (${status}).`;

const READ_MS = 10_000;

async function readDirectory(signal: AbortSignal): Promise<SourceDirectory | number> {
	const answer = await fetch("/api/graph/sources", { cache: "no-store", signal });
	return answer.ok ? await answer.json() as SourceDirectory : answer.status;
}

/**
 * The folder Delete (owner, 2026-11-18): the folder, its subfolders and
 * every session inside go, practice sessions hidden by the type filter
 * included, after the session dialog's confirmation. Imported notes inside
 * move to the parent. A folder without sessions goes at once, unless it has a
 * subfolder or a note that `shown` does not have.
 *
 * `start` reads the folders again. Each turn gives a session a new version, and
 * the server deletes only the versions that the learner saw in the dialog.
 */
export function useFolderDeletion(shown: SourceDirectory | undefined, reportFailure: (message: string) => void) {
	const [folder, setFolder] = useState<FolderUpForDeletion | null>(null);
	/** The folder that the learner chose last, while the read of the folders runs. */
	const reading = useRef<{ id: string; stop: AbortController } | null>(null);
	/** The folders that go at once. Each one stays here until the list does not have it any more. */
	const deleting = useRef(new Set<string>());
	const [busyIds, setBusyIds] = useState<readonly string[]>([]);
	const showBusy = useCallback(() => setBusyIds([...deleting.current, ...(reading.current ? [reading.current.id] : [])]), []);
	const latest = useRef(shown);
	latest.current = shown;

	useEffect(() => {
		const before = deleting.current.size;
		for (const id of deleting.current) if (!shown?.organization.folders.some((f) => f.id === id)) deleting.current.delete(id);
		if (deleting.current.size !== before) showBusy();
	}, [shown, showBusy]);

	const deleteNow = useCallback(async (id: string, scope: FolderDeletionScope) => {
		deleting.current.add(id);
		showBusy();
		const fail = (message: string) => {
			deleting.current.delete(id);
			showBusy();
			reportFailure(message);
		};
		try {
			const res = await fetch(`/api/graph/sources/folders/${encodeURIComponent(id)}?mode=preserve-graph`, {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(scope),
			});
			if (!res.ok) fail(((await res.json().catch(() => ({}))) as { error?: string }).error ?? refusal(res.status));
		} catch {
			fail(NO_ANSWER);
		}
	}, [reportFailure, showBusy]);

	const start = useCallback(async (id: string) => {
		if (reading.current?.id === id || deleting.current.has(id)) return; // the same Delete again
		reading.current?.stop.abort();
		const current = { id, stop: new AbortController() };
		reading.current = current;
		showBusy();
		const known = latest.current ? folderDeletionScope(latest.current, id) : null;
		const timer = setTimeout(() => current.stop.abort(), READ_MS);
		const directory = await readDirectory(current.stop.signal).catch(() => null);
		clearTimeout(timer);
		if (reading.current !== current) return; // the learner chose another folder during the read
		reading.current = null;
		showBusy();
		if (directory === null) return reportFailure(NO_ANSWER);
		if (typeof directory === "number") return reportFailure(refusal(directory));
		const { folders } = directory.organization;
		const found = folders.find((f) => f.id === id);
		const scope = folderDeletionScope(directory, id);
		if (!found || !scope) return reportFailure("This folder changed. Nothing was deleted.");
		const isKnown = scope.folderIds.every((one) => known?.folderIds.includes(one)) && scope.noteIds.every((one) => known?.noteIds.includes(one));
		if (scope.chatIds.length === 0 && isKnown) return deleteNow(id, scope);
		const copy = folderDeleteCopy({
			sessions: scope.chatIds.length,
			subfolders: scope.folderIds.length - 1,
			notes: scope.noteIds.length,
			parentName: found.parentId === null ? null : folders.find((f) => f.id === found.parentId)?.name ?? null,
		});
		setFolder({ id, name: found.name, copy, scope });
	}, [reportFailure, showBusy, deleteNow]);
	const close = useCallback(() => setFolder(null), []);

	return { folder, busyIds, start, close };
}
