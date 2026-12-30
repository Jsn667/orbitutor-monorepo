/**
 * The removal list of this computer, `<dataDir>/sync/removed.json` (ADR 0005,
 * section 6): the ideas, arguments and imported notes that the learner deleted
 * alone. A phone gets it, so they do not come back. The delete of a lesson puts
 * nothing on it.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { NotesSource } from "@orbitutor/core/contracts";
import type { RemovalList } from "@orbitutor/core/sync/index";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import { graphStore } from "./graph.ts";
import { SYNC_DIR } from "./sync-files.ts";

export const REMOVED_FILE = path.join(/* turbopackIgnore: true */ SYNC_DIR, "removed.json");
const REMOVED_VERSION = 1;
/** A newer app saved the list. */
export class NewerListError extends Error {
	constructor() {
		super("A newer version of OrbiTutor saved the list of the deleted ideas. Update the app, and then try again.");
		this.name = "NewerListError";
	}
}

function parse(raw: string): (Partial<RemovalList> & { version?: unknown }) | null {
	try {
		return JSON.parse(raw) as Partial<RemovalList> | null;
	} catch {
		return null;
	}
}

/** Throws when the file is newer. A damaged list gives an empty one, and its file stays under another name. */
export function readRemoved(): RemovalList {
	let raw: string;
	try {
		raw = fs.readFileSync(/* turbopackIgnore: true */ REMOVED_FILE, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ids: [], notes: [] };
		throw error;
	}
	const list = parse(raw);
	if (typeof list?.version === "number" && list.version > REMOVED_VERSION) throw new NewerListError();
	if (Array.isArray(list?.ids) && Array.isArray(list.notes)) return { ids: list.ids, notes: list.notes };
	console.error("[sync] the list of the deleted ideas is damaged. The app starts a new one. A phone can bring back ideas that were on it.");
	fs.renameSync(REMOVED_FILE, `${REMOVED_FILE}.damaged`);
	return { ids: [], notes: [] };
}

function write({ ids, notes }: RemovalList): void {
	fs.mkdirSync(/* turbopackIgnore: true */ SYNC_DIR, { recursive: true, mode: 0o700 });
	writeFileAtomicSync(REMOVED_FILE, JSON.stringify({ version: REMOVED_VERSION, ids, notes }), { mode: 0o600 });
	removeLeftoverTemps(REMOVED_FILE);
}

/** Call it before the lines leave the graph files. A stop between the two is safe, because of `checkRemoved`. */
export function addRemoved(ids: Iterable<string>, notes: readonly Pick<NotesSource, "id" | "importedAt">[] = []): void {
	const list = readRemoved();
	const allIds = new Set([...list.ids, ...ids]);
	const known = new Set(list.notes.map((note) => `${note.id} ${note.importedAt}`));
	const added = notes.filter((note) => !known.has(`${note.id} ${note.importedAt}`)).map(({ id, importedAt }) => ({ id, importedAt }));
	if (allIds.size === list.ids.length && added.length === 0) return;
	write({ ids: [...allIds], notes: [...list.notes, ...added] });
}

/** At the start: a listed line that is still in the files leaves the list, because its delete did not end. */
export function checkRemoved(): void {
	const list = readRemoved();
	if (list.ids.length === 0 && list.notes.length === 0) return;
	const here = new Set([...graphStore.readNodes(), ...graphStore.readChains()].map((line) => line.id));
	const notesHere = new Set(graphStore.readSources().map((note) => `${note.id} ${note.importedAt}`));
	const next = { ids: list.ids.filter((id) => !here.has(id)), notes: list.notes.filter((note) => !notesHere.has(`${note.id} ${note.importedAt}`)) };
	if (next.ids.length !== list.ids.length || next.notes.length !== list.notes.length) write(next);
}
