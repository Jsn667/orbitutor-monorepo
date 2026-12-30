"use client";

import { useCallback, useRef, useState } from "react";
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

/**
 * The folder Delete (owner, 2026-11-18): the folder, its subfolders and
 * every session inside go, practice sessions hidden by the type filter
 * included, after the session dialog's confirmation. Imported notes inside
 * move to the parent. A folder without sessions goes at once.
 *
 * `start` reads the folders again. Each turn gives a session a new version, and
 * the server deletes only the versions that the learner saw in the dialog.
 */
export function useFolderDeletion(reportFailure: (message: string) => void) {
	const [folder, setFolder] = useState<FolderUpForDeletion | null>(null);
	const last = useRef(0);

	const start = useCallback(async (id: string) => {
		const current = ++last.current;
		try {
			const answer = await fetch("/api/graph/sources", { cache: "no-store" });
			if (!answer.ok) return reportFailure(refusal(answer.status));
			const directory = await answer.json() as SourceDirectory;
			if (current !== last.current) return; // the learner chose another folder during the read
			const { folders } = directory.organization;
			const found = folders.find((f) => f.id === id);
			const scope = folderDeletionScope(directory, id);
			if (!found || !scope) return reportFailure("This folder changed. Nothing was deleted.");
			if (scope.chatIds.length > 0) {
				const copy = folderDeleteCopy({
					sessions: scope.chatIds.length,
					subfolders: scope.folderIds.length - 1,
					notes: scope.noteIds.length,
					parentName: found.parentId === null ? null : folders.find((f) => f.id === found.parentId)?.name ?? null,
				});
				return setFolder({ id, name: found.name, copy, scope });
			}
			const res = await fetch(`/api/graph/sources/folders/${encodeURIComponent(id)}?mode=preserve-graph`, {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(scope),
			});
			if (!res.ok) reportFailure(((await res.json().catch(() => ({}))) as { error?: string }).error ?? refusal(res.status));
		} catch {
			reportFailure(NO_ANSWER);
		}
	}, [reportFailure]);
	const close = useCallback(() => setFolder(null), []);

	return { folder, start, close };
}
