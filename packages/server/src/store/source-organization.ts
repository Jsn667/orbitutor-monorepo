/**
 * The folders of the lessons and of the imported notes, in one JSON file.
 *
 * `folders` and `placements` are what the screens read. The field `sync` has the
 * change numbers and the deleted folders (ADR 0005, section 6). `read` never
 * gives it. An older app keeps `sync` but does not update it, so a number counts
 * only while the visible part shows its value (`reconciled`).
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { GRAPH_FORMAT_FILE, SOURCE_ORGANIZATION_FILE } from "#server/config.ts";
import { emptySourceOrganization, parseSourceOrganization, type SourceOrganization } from "@orbitutor/core/source-organization";
import type { SourceOrganizationStore } from "@orbitutor/core/ports";
import { emit } from "@orbitutor/core/events";
import {
	asOwn, emptyOrganization, mergeOrganization, nextChange, shownOrganization,
	type Numbered, type SyncFolder, type SyncOrganization, type SyncPlacement,
} from "@orbitutor/core/sync/index";
import { assertGraphFormat, ensureGraphFormat } from "./graph-format.ts";
import { putFileSync, removeLeftoverTemps, writeReadyFile, type NewFile } from "./atomic-write.ts";

/** The folder of a lesson record. `own`: the learner moved the lesson on this computer. */
export type LessonFolder = Numbered<string | null> & { own?: true };
interface SyncedOrganization extends SyncOrganization {
	lessons: Record<string, LessonFolder>;
}
type OrganizationFile = SourceOrganization & { sync?: SyncedOrganization };

/** The notes have ids of their own form, and only a note has a display name here. All other places are of lessons. */
const isNote = (id: string, name?: string): boolean => id.startsWith("src_") || name !== undefined;

function readFile(): OrganizationFile {
	assertGraphFormat();
	let raw: string;
	try { raw = fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8"); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptySourceOrganization();
		throw error;
	}
	return parseSourceOrganization(JSON.parse(raw));
}

const visibleOf = ({ sync: _sync, ...visible }: OrganizationFile): SourceOrganization => visible;

const foldersOf = (lessons: SyncedOrganization["lessons"]) => new Map(Object.entries(lessons).map(([id, folder]) => [id, folder.value]));
/** Every id is a key, so `__proto__` is only a text. */
const recordOf = <T>(entries: Iterable<readonly [string, T]>): Record<string, T> => Object.fromEntries(entries);

function savedSync(sync: unknown): SyncedOrganization {
	const { folders, placements, lessons } = (sync ?? {}) as Partial<SyncedOrganization>;
	const isGood = Array.isArray(folders) && Array.isArray(placements) && typeof lessons === "object" && lessons !== null;
	return isGood ? { folders, placements, lessons } : { ...emptyOrganization(), lessons: {} };
}

/** Gives each difference between the saved records and what the screens show a new number. `numberAfter` gets the last one. */
function reconciled(saved: SyncedOrganization, visible: SourceOrganization, numberAfter: (last: number) => number): SyncedOrganization {
	const shown = shownOrganization(saved, foldersOf(saved.lessons));
	const shownFolders = new Map(shown.folders.map((folder) => [folder.id, folder]));
	const known = new Map(saved.folders.map((folder) => [folder.id, folder]));
	const next = new Map(visible.folders.map((folder) => [folder.id, folder]));
	const by = "computer" as const;
	const folders = saved.folders.map((folder): SyncFolder => {
		const [before, now] = [shownFolders.get(folder.id), next.get(folder.id)];
		if (!now) return folder.value.deleted ? folder : { ...asOwn<SyncFolder>(folder), value: { ...folder.value, deleted: true }, change: numberAfter(folder.change), by };
		if (before && before.name === now.name && before.parentId === now.parentId) return folder;
		return { ...asOwn<SyncFolder>(folder), value: { name: now.name, parentId: now.parentId, deleted: false }, change: numberAfter(folder.change), by };
	});
	for (const { id, name, parentId, createdAt, importPath } of visible.folders)
		if (!known.has(id)) folders.push({ id, createdAt, ...(importPath === undefined ? {} : { importPath }), value: { name, parentId, deleted: false }, change: numberAfter(-1), by });

	const notes = new Map(saved.placements.map((place) => [place.id, place]));
	const placements: SyncPlacement[] = [];
	const lessons: [string, LessonFolder][] = [];
	for (const [id, { folderId, name }] of Object.entries(visible.placements)) {
		const before = Object.hasOwn(shown.placements, id) ? shown.placements[id] : undefined;
		if (isNote(id, name)) {
			const place = notes.get(id);
			const same = place && before?.folderId === folderId && before.name === name;
			placements.push(same ? place : { id, value: { folderId, ...(name === undefined ? {} : { name }) }, change: numberAfter(place?.change ?? -1), by });
		} else {
			const lesson = Object.hasOwn(saved.lessons, id) ? saved.lessons[id] : undefined;
			lessons.push([id, lesson && before?.folderId === folderId ? lesson : { value: folderId, change: numberAfter(lesson?.change ?? -1), by, own: true }]);
		}
	}
	return { folders, placements, lessons: recordOf(lessons) };
}

/** All numbers, also after a change by an older app. A record with no number gets 0. */
function readSync(file: OrganizationFile): SyncedOrganization {
	return reconciled(savedSync(file.sync), visibleOf(file), (last) => last + 1);
}

const textOf = (visible: SourceOrganization, sync: SyncedOrganization): string => `${JSON.stringify({ ...parseSourceOrganization(visible), sync }, null, "\t")}\n`;
function putFile(content: NewFile): void {
	putFileSync(SOURCE_ORGANIZATION_FILE, content);
	removeLeftoverTemps(SOURCE_ORGANIZATION_FILE); // crash leftovers could still place deleted sources
	emit("sources-changed", {});
}
function writeFile(visible: SourceOrganization, sync: SyncedOrganization): void {
	const text = textOf(visible, sync);
	fs.mkdirSync(path.dirname(SOURCE_ORGANIZATION_FILE), { recursive: true });
	ensureGraphFormat();
	putFile({ parts: () => [text] });
}

/** What the screens read. It comes from the raw records. */
function visibleFrom(file: OrganizationFile, sync: SyncedOrganization): SourceOrganization {
	const { folders, placements } = shownOrganization(sync, foldersOf(sync.lessons));
	return { ...visibleOf(file), folders, placements };
}

export const sourceOrganizationStore: SourceOrganizationStore = {
	read: () => visibleOf(readFile()),
	write(state) {
		const now = Date.now();
		writeFile(visibleOf(state), reconciled(readSync(readFile()), state, (last) => nextChange(last, now)));
	},
};

// ─── For the sync (ADR 0005, section 6) ──────────────────────────────────────

/** The folders and the places of the notes, with their numbers, their marks and the deleted folders. */
export function readSyncedOrganization(): SyncOrganization {
	const { folders, placements } = readSync(readFile());
	return { folders, placements };
}

/** Changes with each write of the folders. */
export const organizationStamp = (): string => [GRAPH_FORMAT_FILE, SOURCE_ORGANIZATION_FILE].map((file) => {
	const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
	return stat ? `${stat.ino}:${stat.size}:${stat.mtimeNs}` : "";
}).join(" ");

/** The new file with the folders. It can go from the worker to the server. */
export interface OrganizationWrite {
	stamp: string;
	/** Undefined: nothing changes. */
	ready?: string;
}
export interface PreparedOrganization {
	write: OrganizationWrite;
	/** How much larger the file is. */
	bytes: number;
	full: number;
	early: boolean;
}
/** Merges the folders of a phone. It writes only a new file in `folder`. Throws when this app cannot read the folders. */
export function prepareOrganization(received: SyncOrganization, arrival: { carrier: string; now: number }, folder: string): PreparedOrganization {
	const stamp = organizationStamp();
	const file = readFile();
	const { lessons, ...own } = readSync(file);
	const used = new Set(Object.values(lessons).flatMap((lesson) => (lesson.value === null ? [] : [lesson.value])));
	const { organization, full, early } = mergeOrganization(own, received, used, { from: "phone", ...arrival });
	const sync = { ...organization, lessons };
	const text = textOf(visibleFrom(file, sync), sync);
	const old = fs.existsSync(SOURCE_ORGANIZATION_FILE) ? fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8") : "";
	const isEmpty = old === "" && organization.folders.length === 0 && organization.placements.length === 0;
	if (text === old || isEmpty) return { write: { stamp }, bytes: 0, full, early };
	const ready = path.join(/* turbopackIgnore: true */ folder, randomUUID());
	writeReadyFile(ready, [text], 0o666);
	return { write: { stamp, ready }, bytes: Math.max(0, Buffer.byteLength(text) - Buffer.byteLength(old)), full, early };
}
/** Gives the new file its name. It has no `await`. False: the folders changed after the preparation, so the caller prepares it again. */
export function commitOrganization({ stamp, ready }: OrganizationWrite): boolean {
	if (organizationStamp() !== stamp) return false;
	if (ready === undefined) return true;
	if (!fs.existsSync(/* turbopackIgnore: true */ ready)) return false;
	ensureGraphFormat();
	putFile({ ready });
	return true;
}

export function readLessonFolders(): ReadonlyMap<string, LessonFolder> {
	return new Map(Object.entries(readSync(readFile()).lessons));
}

/**
 * Saves the folders of some lesson records. Null removes the place of a record
 * that is not there any more. A deleted folder comes back when a lesson needs it.
 */
export function writeLessonFolders(changes: ReadonlyMap<string, LessonFolder | null>, now: number): void {
	const file = readFile();
	const { lessons: saved, ...organization } = readSync(file);
	const lessons = new Map(Object.entries(saved));
	for (const [id, folder] of changes) if (folder) lessons.set(id, folder); else lessons.delete(id);
	const used = new Set([...changes.values()].flatMap((folder) => (folder?.value ? [folder.value] : [])));
	const merged = mergeOrganization(organization, emptyOrganization(), used, { from: "phone", carrier: "", now });
	const sync = { ...merged.organization, lessons: recordOf(lessons) };
	writeFile(visibleFrom(file, sync), sync);
}
