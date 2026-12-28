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
import { deleteVersion, recordsOf, type SyncFamily } from "@orbitutor/core/sync/index";
import { SyncStoreError } from "../store/sync-records.ts";
import { forgetChat } from "./chat-memory.ts";
import { sideChats } from "./side-chat.ts";
import { shownGraphStore } from "./shown-graph.ts";
import { stores } from "./stores.ts";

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

/** The selected records of each family. The delete of one version can change the record ids of the others, so all go together. */
function byFamily(chatIds: readonly string[]): Map<string, Set<string>> {
	const out = new Map<string, Set<string>>();
	for (const id of chatIds) {
		const family = stores.syncStore.familyIdOf(id);
		out.set(family, (out.get(family) ?? new Set()).add(id));
	}
	return out;
}

/** The other versions of the selected lessons. Their record ids can change, so no work can run in them. */
export function siblingsOf(chatIds: readonly string[]): string[] {
	const selected = byFamily(chatIds);
	const find = stores.syncStore.lessonFinder();
	return [...selected].flatMap(([family, ids]) => find(family).filter((id) => !ids.has(id)));
}

/**
 * Moves lessons to the Trash. The learner knows about it, so their days start at
 * once. No `await`: the caller checked that nothing runs in them. First it reads
 * each family. Thus a lesson that this app cannot read stops the delete before
 * the first change.
 */
export function moveChatsToTrash(chatIds: readonly string[], mode: ChatDeleteMode): { stats: ChatDeletionStats; jobsRemoved: number } {
	const { syncStore } = stores;
	const selected = byFamily(chatIds);
	try {
		for (const id of selected.keys()) {
			const { state } = syncStore.readFamily(id);
			if (state === "unreadable" || state === "newer") throw new SyncStoreError(state);
		}
		const siblings = siblingsOf(chatIds);
		const before = linesOf();
		for (const [id, records] of selected) {
			syncStore.updateFamily(id, (family) => withoutRecords(family, records, mode));
			for (const chatId of records) forgetChat(chatId);
			// Another version can get another record id, and its side answer would go to the wrong one.
			for (const chatId of siblings) sideChats.stopAll(chatId);
		}
		const after = linesOf();
		return {
			// What the learner does not see any more. The files keep it until the Trash is empty.
			stats: { nodesRemoved: [...before.nodes].filter((node) => !after.nodes.has(node)).length, chainsRemoved: before.chains - after.chains, coverageRemoved: 0, checkpointsRemoved: 0 },
			jobsRemoved: 0,
		};
	} catch (error) {
		throw asTrashError(error);
	}
}

function withoutRecords(family: SyncFamily | null, records: ReadonlySet<string>, mode: ChatDeleteMode): SyncFamily {
	if (!family) throw new SyncStoreError("unreadable");
	const versions = recordsOf(family).filter(({ recordId }) => records.has(recordId)).map(({ version }) => version);
	const clock = { now: Date.now(), device: "computer" as const };
	return versions.reduce((next, version) => deleteVersion(next, version, mode, `del_${randomUUID()}`, clock), family);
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
 * Trash come later, because they can rewrite large files. Gives a function that
 * stops the timers.
 */
export function startTrash(): () => void {
	const { syncStore } = stores;
	if (!syncStore.hasTrash()) return () => undefined;
	logged("the repair of the lessons", () => syncStore.recoverFamilies());
	logged("the check of the removal list", () => syncStore.checkRemoved());
	const pass = () => logged("the day of the Trash", () => syncStore.passDay());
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
