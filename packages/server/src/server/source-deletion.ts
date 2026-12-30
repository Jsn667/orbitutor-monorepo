import { deleteSourcesTraces, type ChatDeleteMode } from "@orbitutor/core/graph-deletion";
import { folderIsEmpty, type SourceDirectory } from "@orbitutor/core/source-organization";
import { folderDeletionScope, type FolderDeletionScope } from "@orbitutor/core/session-folders";
import { extractionStatuses } from "../agent/subagents/extraction.ts";
import { stores } from "./stores.ts";
import { sourceDirectory } from "./source-organization.ts";
import { deleteIdleChatRecord, runningWorkBlocker, settleChatsForDeletion } from "./chats.ts";
import { graphRevision } from "./graph.ts";
import { SyncStoreError } from "../store/sync-load.ts";
import { deleteFromGraph, moveChatsToTrash, siblingsOf, TrashError, type VersionKeys } from "./trash.ts";

export class SourceDeletionError extends Error {
	constructor(message: string, public status = 400, public code = "invalid_source_deletion") { super(message); }
}
export interface SourceDeletionRequest { sourceIds: string[]; folderIds: string[]; deleteSessions: boolean; versionKeys: VersionKeys }
/** The versions that the learner saw. An app that does not know them sends none. */
function parseVersionKeys(raw: unknown, invalid: () => SourceDeletionError): Record<string, string> {
	if (raw === undefined) return {};
	if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Object.values(raw).every((key) => typeof key === "string")) throw invalid();
	return { ...raw } as Record<string, string>;
}
export function parseSourceDeletion(raw: unknown): SourceDeletionRequest {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SourceDeletionError("Invalid source deletion request.");
	const r = raw as Record<string, unknown>;
	const ids = (value: unknown) => {
		if (!Array.isArray(value) || !value.every((id) => typeof id === "string" && id.length > 0)) throw new SourceDeletionError("Source and folder IDs must be arrays of non-empty strings.");
		return [...new Set(value)] as string[];
	};
	if (typeof r.deleteSessions !== "boolean") throw new SourceDeletionError("Session deletion must be explicitly selected or declined.");
	const result = { sourceIds: ids(r.sourceIds), folderIds: ids(r.folderIds), deleteSessions: r.deleteSessions, versionKeys: parseVersionKeys(r.versionKeys, () => new SourceDeletionError("The versions of the sessions must be text.")) };
	if (!result.sourceIds.length && !result.folderIds.length) throw new SourceDeletionError("Select at least one source or folder.");
	return result;
}

/** Moves the lessons to the Trash, or deletes them where there is none. The
 * caller deletes the graph traces itself where there is no Trash. */
function deleteChats(ids: readonly string[], mode: ChatDeleteMode, keys: VersionKeys): void {
	if (stores.syncStore.hasTrash()) {
		try {
			moveChatsToTrash(ids, mode, keys);
			return;
		} catch (error) {
			throw error instanceof TrashError ? new SourceDeletionError(error.message, error.status, error.code) : error;
		}
	}
	for (const id of ids) {
		const outcome = deleteIdleChatRecord(id);
		if (!outcome.ok) throw new SourceDeletionError(outcome.error, outcome.status, outcome.code);
	}
}

/** A single synchronous deletion stretch, after the same global extraction
 * refusal as the old chains-view deletion. No imports or turns are cancelled.
 * Missing entries are harmless on retry after a partially completed I/O failure. */
export const deleteSources = (raw: unknown): SourceDirectory & { graphRevision: number } => stores.syncStore.readJobsOnce(() => deleteSelected(parseSourceDeletion(raw)));

function deleteSelected(request: SourceDeletionRequest): SourceDirectory & { graphRevision: number } {
	const directory = sourceDirectory.read(); // validate organization before any destructive write
	const targets = directory.sources.filter((s) => request.sourceIds.includes(s.id));
	if (targets.length && extractionStatuses().length) throw new SourceDeletionError("An extraction is running — try again when the activity dock drains.", 409, "extraction_running");
	const isOther = ({ id, versionKey }: { id: string; versionKey?: string }) => Object.hasOwn(request.versionKeys, id) && request.versionKeys[id] !== versionKey;
	if (targets.some(isOther)) throw new SourceDeletionError(new SyncStoreError("busy").message, 409, "lesson_busy");
	const deletedChats = request.deleteSessions ? targets.filter((entry) => entry.kind === "chat").map((entry) => entry.id) : [];
	for (const id of [...deletedChats, ...siblingsOf(deletedChats)]) {
		const blocker = runningWorkBlocker(id);
		if (blocker) throw new SourceDeletionError(blocker.error, blocker.status, blocker.code);
	}
	// Clear the whole selected batch in one graph rewrite. Kept chats lose
	// coverage/checkpoints too, so their unchanged messages can be re-extracted.
	// With a Trash, the ideas of a deleted chat stay in the files until the Trash
	// is empty. The ideas of all versions of a lesson have one id.
	const { hasTrash, familyIdOf, addRemoved } = stores.syncStore;
	if (hasTrash()) deleteChats(deletedChats, "delete-nodes", request.versionKeys);
	const inTrash = new Set(hasTrash() ? deletedChats : []);
	const purged = new Set(targets.filter((s) => !inTrash.has(s.id)).map((s) => (s.kind === "chat" ? familyIdOf(s.id) : s.id)));
	const noteIds = new Set(targets.filter((s) => s.kind === "notes").map((s) => s.id));
	if (noteIds.size > 0) addRemoved([], stores.graphStore.readSources().filter((note) => noteIds.has(note.id)));
	deleteFromGraph((graph) => deleteSourcesTraces(graph, purged, "delete-nodes"));
	stores.graphStore.deleteSources(noteIds);
	if (!hasTrash()) deleteChats(deletedChats, "delete-nodes", {});
	const removed = new Set(request.sourceIds.filter((id) => !directory.sources.some((s) => s.id === id)));
	for (const entry of targets) if (entry.kind !== "chat" || request.deleteSessions) removed.add(entry.id);
	// Read again: the other versions of a deleted lesson can have another record id now.
	const remaining = sourceDirectory.read();
	for (const id of removed) if (remaining.sources.some((s) => s.id === id && s.kind === "chat")) removed.delete(id);
	const state = structuredClone(remaining.organization);
	state.placements = Object.fromEntries(Object.entries(state.placements).filter(([id]) => !removed.has(id)));
	const remainingSources = new Set(remaining.sources.map((s) => s.id));
	// Bottom-up fixed point: remove selected empty descendants, then their
	// emptied ancestors. Kept conversations and unselected entries block removal.
	let changed = true;
	while (changed) {
		changed = false;
		for (const id of request.folderIds) {
			if (state.folders.some((f) => f.id === id) && folderIsEmpty(state, id, remainingSources)) {
				state.folders = state.folders.filter((f) => f.id !== id);
				state.placements = Object.fromEntries(Object.entries(state.placements).filter(([, p]) => p.folderId !== id));
				changed = true;
			}
		}
	}
	if (JSON.stringify(state) !== JSON.stringify(remaining.organization)) stores.sourceOrganizationStore.write(state);
	return { ...sourceDirectory.read(), graphRevision: graphRevision() };
}

function parseFolderDeletionScope(raw: unknown): FolderDeletionScope {
	const invalid = () => new SourceDeletionError("A folder deletion must include the reviewed scope.", 400, "bad_folder_scope");
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid();
	const r = raw as Record<string, unknown>;
	const ids = (value: unknown): string[] => {
		if (!Array.isArray(value) || !value.every((id) => typeof id === "string" && id.length > 0)) throw invalid();
		return [...value].sort();
	};
	if (r.parentId !== null && (typeof r.parentId !== "string" || !r.parentId)) throw invalid();
	return { parentId: r.parentId, folderIds: ids(r.folderIds), chatIds: ids(r.chatIds), noteIds: ids(r.noteIds), versionKeys: parseVersionKeys(r.versionKeys, invalid) };
}

function requireFolderDeletionScope(directory: SourceDirectory, folderId: string, expected: FolderDeletionScope) {
	const actual = folderDeletionScope(directory, folderId);
	if (!actual) throw new SourceDeletionError("This folder no longer exists.", 404, "not_found");
	const equalIds = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
	const isOther = (id: string) => expected.versionKeys?.[id] !== undefined && expected.versionKeys[id] !== actual.versionKeys?.[id];
	if (actual.parentId !== expected.parentId || actual.chatIds.some(isOther) || !equalIds(actual.folderIds, expected.folderIds)
		|| !equalIds(actual.chatIds, expected.chatIds) || !equalIds(actual.noteIds, expected.noteIds)) {
		throw new SourceDeletionError("The folder changed. Nothing was deleted. Open Delete again to review its current contents.", 409, "folder_scope_changed");
	}
	return actual;
}

function blockedIn(title: string | null, code: string, error: string): SourceDeletionError {
	const name = `“${title ?? "Untitled"}”`;
	const message = code === "turn_in_flight" ? `A turn is running in ${name} — try again when it finishes`
		: code === "jobs_running" ? `Background jobs are still running in ${name} — try again when they finish`
		: code === "extraction_winding_down" ? `The extraction of ${name} is still winding down — try again in a moment`
		: error;
	return new SourceDeletionError(message, code === "extraction_winding_down" ? 503 : 409, code);
}

/**
 * The sidebar's folder Delete (owner, 2026-11-18): the folder, every
 * subfolder, and every session inside (practice included) go; imported
 * notes and other non-session placements inside move out to the deleted
 * folder's parent (top level for a top-level folder), keeping their graph
 * contribution. `mode` is the session dialog's choice, applied to every
 * session: preserve-graph keeps their graph contributions, delete-nodes
 * removes their traces. The single-session choreography, batched: gates
 * (409, nothing touched) → the sessions' extraction runs cancelled and
 * awaited (503 on timeout) → one synchronous block (one ledger rewrite,
 * the session records, then the organization). Chains' source deletion is
 * unchanged.
 */
export async function deleteFolderWithSessions(folderId: string, mode: ChatDeleteMode, rawScope: unknown): Promise<SourceDirectory & { graphRevision: number; deletedChatIds: string[] }> {
	if (mode !== "preserve-graph" && mode !== "delete-nodes") throw new SourceDeletionError('mode must be "preserve-graph" or "delete-nodes"', 400, "bad_mode");
	const expected = parseFolderDeletionScope(rawScope);
	const initial = sourceDirectory.read();
	const before = requireFolderDeletionScope(initial, folderId, expected);
	const settled = await settleChatsForDeletion([...before.chatIds, ...siblingsOf(before.chatIds)]);
	if (settled) {
		const title = initial.sources.find((c) => c.id === settled.chatId)?.label ?? null;
		throw blockedIn(title, settled.failure.code, settled.failure.error);
	}

	// THE SYNC BLOCK — no awaits below. Re-read: the folder's contents may
	// have changed during the wind-down; every target is checked before any
	// write, so a refusal still touches nothing.
	const directory = sourceDirectory.read();
	const targets = requireFolderDeletionScope(directory, folderId, expected);
	const running = new Set(extractionStatuses().map((run) => run.chatId));
	const labels = new Map(directory.sources.map((source) => [source.id, source.label]));
	stores.syncStore.readJobsOnce(() => {
		for (const id of [...targets.chatIds, ...siblingsOf(targets.chatIds)]) {
			const title = labels.get(id) ?? null;
			const blocker = runningWorkBlocker(id);
			if (blocker) throw blockedIn(title, blocker.code, blocker.error);
			if (running.has(id)) throw blockedIn(title, "extraction_winding_down", "");
		}
	});
	const chatIds = new Set(targets.chatIds);
	if (!stores.syncStore.hasTrash()) deleteSourcesTraces(stores.graphStore, chatIds, mode);
	deleteChats([...chatIds], mode, targets.versionKeys ?? {});
	const remaining = sourceDirectory.read();
	const state = structuredClone(remaining.organization);
	const kept = new Set(remaining.sources.filter((s) => s.kind === "chat").map((s) => s.id));
	const folderIds = new Set(targets.folderIds);
	const parentId = targets.parentId;
	state.folders = state.folders.filter((f) => !folderIds.has(f.id));
	state.placements = Object.fromEntries(Object.entries(state.placements).flatMap(([id, placement]) => {
		if (chatIds.has(id) && !kept.has(id)) return [];
		if (placement.folderId !== null && folderIds.has(placement.folderId)) return [[id, { ...placement, folderId: parentId }]];
		return [[id, placement]];
	}));
	stores.sourceOrganizationStore.write(state);
	return { ...sourceDirectory.read(), graphRevision: graphRevision(), deletedChatIds: [...chatIds].filter((id) => !kept.has(id)) };
}
