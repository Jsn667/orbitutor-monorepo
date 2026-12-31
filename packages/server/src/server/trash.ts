/**
 * The Trash of the desktop (ADR 0005, section 4). Each delete of a lesson moves
 * it to the Trash, where it stays for 30 days. The jobs, the coverage and the
 * ideas stay in the files until the lesson leaves the Trash.
 *
 * An app with no Trash (`hasTrash` is false, for example the web app) does not
 * use this file: its delete is final.
 */
import { randomUUID } from "node:crypto";
import type { ChatDeleteMode, ChatDeletionStats } from "@orbitutor/core/graph-deletion";
import type { GraphStore } from "@orbitutor/core/ports";
import { deleteVersion, trashKey, type SyncFamily } from "@orbitutor/core/sync/index";
import { extractionStatuses } from "../agent/subagents/extraction.ts";
import { SyncStoreError, type VersionName } from "../store/sync-load.ts";
import { forgetChat } from "./chat-memory.ts";
import { sideChats } from "./side-chat.ts";
import { finishPractice } from "./sync/practice-marks.ts";
import { continueRemovals } from "./sync/remove-device.ts";
import { placeNewIdeas } from "./sync/shared.ts";
import { shownGraphStore } from "./shown-graph.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";

const DISK_FULL = "The computer could not save the change. Free some space on it, and then try again.";
const NOT_SAVED = "The computer could not save the change. Nothing is lost. Try again.";

/** A change of the Trash that the learner must know about. The message has no path and no system text. */
export class TrashError extends Error {
	readonly status: 409 | 500 | 507;
	readonly code: `lesson_${SyncStoreError["code"]}` | "disk_full" | "not_saved";
	constructor(status: TrashError["status"], code: TrashError["code"], message: string) {
		super(message);
		this.name = "TrashError";
		this.status = status;
		this.code = code;
	}
}
function asTrashError(error: unknown): unknown {
	if (error instanceof SyncStoreError) return new TrashError(409, `lesson_${error.code}`, error.message);
	const code = (error as NodeJS.ErrnoException | null)?.code;
	if (code === "ENOSPC" || code === "EDQUOT") return new TrashError(507, "disk_full", DISK_FULL);
	return typeof code === "string" ? new TrashError(500, "not_saved", NOT_SAVED) : error;
}

const linesOf = () => ({ nodes: new Set(shownGraphStore.readNodes().map((node) => node.id)), chains: shownGraphStore.readChains().length });

/**
 * The deletes that stopped with an error, by record id. The record can have
 * another version now, or none. The retry must delete the version that the
 * learner selected, and never the other one.
 */
const stopped = new Map<string, VersionName>();
/** True for a delete that stopped with an error. Its record can be gone already. */
export const isStoppedDelete = (chatId: string): boolean => stopped.has(chatId);
/**
 * The learner opened a lesson that is here, so the next delete is for the version
 * that it has now. The app forgets a stopped delete whose version is in the Trash,
 * because the record then has another version. It
 * does not forget it in the delete itself: "Try again" in a dialog that is still
 * open would then delete the other version.
 */
export function openedChat(chatId: string): void {
	const name = stopped.get(chatId);
	if (name && stores.syncStore.isInTrash(name)) stopped.delete(chatId);
}

/** True for a version that is in the Trash: the request came two times. */
export const isDeletedVersion = (chatId: string, key: string): boolean => stores.syncStore.isInTrash({ family: familyOf(chatId), key });

const familyOf = (chatId: string): string => stopped.get(chatId)?.family ?? stores.syncStore.familyIdOf(chatId);

/** The other versions of the selected lessons. Their record ids can change, so no work can run in them. */
export function siblingsOf(chatIds: readonly string[]): string[] {
	const selected = new Set(chatIds);
	const find = stores.syncStore.lessonFinder();
	return [...new Set(chatIds.map(familyOf))].flatMap((family) => find(family).filter((id) => !selected.has(id)));
}

/** One selected record: the version that it had at the first try, and the one that it has now. */
interface Selected {
	chatId: string;
	names: VersionName[];
}
/** `trashKey` of the version that the learner saw, by record id (`versionKeyOf`). */
export type VersionKeys = Readonly<Record<string, string | undefined>>;
/**
 * The selected records of each family. The delete of one version can change the
 * record ids of the others, so all go together. A key selects only its own
 * version: not the one of an earlier try, and not the one that is there now.
 */
function byFamily(chatIds: readonly string[], keys: VersionKeys): Map<string, Selected[]> {
	const out = new Map<string, Selected[]>();
	for (const chatId of chatIds) {
		const key = Object.hasOwn(keys, chatId) ? keys[chatId] : undefined;
		const names = key === undefined ? [stopped.get(chatId), stores.syncStore.versionNameOf(chatId)].filter((name) => name != null) : [{ family: familyOf(chatId), key }];
		const family = names[0]?.family ?? familyOf(chatId);
		out.set(family, [...(out.get(family) ?? []), { chatId, names: names.filter((name) => name.family === family) }]);
	}
	return out;
}

/**
 * Moves lessons to the Trash. The learner knows about it, so their days start at
 * once. No `await`: the caller checked that nothing runs in them. First it reads
 * each family. Thus a lesson that this app cannot read stops the delete before
 * the first change. With a key of another version, nothing changes and the error is "busy".
 */
export const moveChatsToTrash = (chatIds: readonly string[], mode: ChatDeleteMode, keys: VersionKeys = {}): { stats: ChatDeletionStats; jobsRemoved: number } => stores.syncStore.readJobsOnce(() => {
	const { syncStore } = stores;
	try {
		const selected = byFamily(chatIds, keys);
		for (const family of selected.keys()) syncStore.checkFamily(family);
		const siblings = siblingsOf(chatIds);
		const before = linesOf();
		for (const [family, records] of selected) {
			for (const { chatId, names } of records) if (names[0]) stopped.set(chatId, names[0]);
			syncStore.updateFamily(family, (now) => withoutVersions(now, records, mode));
			for (const { chatId } of records) {
				stopped.delete(chatId);
				forgetChat(chatId);
			}
		}
		// Another version can get another record id, and its side answer would go to the wrong one.
		for (const chatId of siblings) sideChats.stopAll(chatId);
		const after = linesOf();
		return {
			// What the learner does not see any more. The files keep it until the Trash is empty.
			stats: { nodesRemoved: [...before.nodes].filter((node) => !after.nodes.has(node)).length, chainsRemoved: before.chains - after.chains, coverageRemoved: 0, checkpointsRemoved: 0 },
			jobsRemoved: 0,
		};
	} catch (error) {
		throw asTrashError(error);
	}
});

/** Finds each version by its messages, because its record id can change. A version that is in the Trash already is done. */
function withoutVersions(family: SyncFamily | null, records: readonly Selected[], mode: ChatDeleteMode): SyncFamily {
	if (!family) throw new SyncStoreError("unreadable");
	const known = new Set([...family.versions, ...family.trash.map((entry) => entry.version)].map(trashKey));
	const selected = new Set(records.map(({ names }) => {
		const name = names.find(({ key }) => known.has(key));
		if (!name) throw new SyncStoreError("busy");
		return name.key;
	}));
	const clock = { now: Date.now(), device: "computer" as const };
	return family.versions
		.filter((version) => selected.has(trashKey(version)))
		.reduce((next, version) => deleteVersion(next, version, mode, `del_${randomUUID()}`, clock), family);
}

/**
 * A delete in the graph itself: one idea, one argument, or the ideas of a kept
 * lesson or a note. The ids that go away are on the removal list before the
 * files change, so a phone does not bring them back (section 6).
 */
export function deleteFromGraph<T>(remove: (graph: GraphStore) => T): T {
	const { graphStore, syncStore } = stores;
	if (syncStore.hasTrash()) {
		const idsOf = (lines: readonly { id: string }[]) => lines.map((line) => line.id);
		const gone = new Set([...idsOf(graphStore.readNodes()), ...idsOf(graphStore.readChains())]);
		const here = new Set<string>();
		let changes = false;
		// The same delete with no write. It shows the lines that stay.
		remove({
			...graphStore,
			rewriteLedgers({ nodes, chains }) {
				changes = true;
				for (const id of [...idsOf(nodes ?? graphStore.readNodes()), ...idsOf(chains ?? graphStore.readChains())]) here.add(id);
			},
			writePositions: () => undefined,
		});
		if (changes) syncStore.addRemoved([...gone].filter((id) => !here.has(id)));
	}
	return remove(graphStore);
}

// ─── The start and the days ──────────────────────────────────────────────────

const HOUR_MS = 60 * 60 * 1000;
const FIRST_DAY_CHECK_MS = 30 * 1000;

const logged = (what: string, work: () => unknown): void => {
	try {
		work();
	} catch (error) {
		console.error(`[sync] ${what} failed:`, error);
	}
};

/**
 * The start of the app: it completes the writes that a stop interrupted, before
 * a lesson opens. It reads only the heads of the other families. The days of the
 * Trash come later, because a lesson that leaves the Trash can rewrite large files. The timer also repairs
 * the writes that stopped with an error. Gives a function that
 * stops the timers.
 */
export function startTrash(): () => void {
	const { syncStore } = stores;
	if (!syncStore.hasTrash()) return () => undefined;
	logged("the repair of the lessons", () => syncStore.recoverFamilies());
	logged("the check of the removal list", () => syncStore.checkRemoved());
	const isBusy = (chatId: string) =>
		isTurnRunning(chatId) || extractionStatuses().some((run) => run.chatId === chatId) || stores.jobStore.listJobs(chatId).some((job) => job.status === "running");
	const pass = () => {
		logged("the repair of the lessons", () => syncStore.recoverFamilies(isBusy));
		logged("the day of the Trash", () => syncStore.passDay());
		logged("the old files of the sync", () => syncStore.cleanFolders());
		void continueRemovals().then(finishPractice).then(() => (syncStore.isGraphSynced() ? placeNewIdeas() : undefined));
	};
	const first = setTimeout(pass, FIRST_DAY_CHECK_MS);
	// The app can stay open for days. A check on the same day changes nothing.
	const each = setInterval(pass, HOUR_MS);
	first.unref();
	each.unref();
	return () => {
		clearTimeout(first);
		clearInterval(each);
	};
}
