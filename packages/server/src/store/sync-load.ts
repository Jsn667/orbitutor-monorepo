/**
 * Reads the family of a lesson from its files (ADR 0005): the lesson files
 * (`chats.ts`), the folders and the family file (`sync-files.ts`). It writes
 * nothing. `sync-records.ts` has the writes.
 */
import { createHash } from "node:crypto";
import type { ChatRecord } from "@orbitutor/core/contracts";
import { comparedOf, copyRecordId, isCopyId, isOwn, newFamily, sameFileId, settleFamily, trashKey, versionOfRecord, type MergedVersion, type SyncFamily, type SyncVersion } from "@orbitutor/core/sync/index";
import { chatIds, chatStamp, chatStore, readChat } from "./chats.ts";
import { isGraphNewer } from "./graph-format.ts";
import { isCleanLesson, versionOfRaw } from "./raw-lesson.ts";
import { markOf, nameOf, waitsForLearner } from "./record-sync.ts";
import { readLessonFolders, type LessonFolder } from "./source-organization.ts";
import { daysLeftOf, readDays } from "./sync-days.ts";
import { familyFileIds, familyStamp, isFileId, readBody, readHead, type FamilyBody, type FamilyHead, type LocalFields, type LocalParts } from "./sync-files.ts";

/** Why a family cannot change. The message is for the learner. */
export class SyncStoreError extends Error {
	readonly code: "unreadable" | "newer" | "id" | "busy";
	constructor(code: SyncStoreError["code"]) {
		super(MESSAGES[code]);
		this.name = "SyncStoreError";
		this.code = code;
	}
}
const MESSAGES = {
	unreadable: "OrbiTutor cannot read the files of this lesson. It did not change them.",
	newer: "A newer version of OrbiTutor saved this lesson. Update the app, and then try again.",
	id: "Another lesson has a file with almost the same name. OrbiTutor did not change it.",
	busy: "Another program changed this lesson at the same time. Try again.",
} as const;

/** How much a read must understand. The sync needs all. The learner can always delete and restore. */
export interface Access {
	/** Also a lesson that the rules cannot read (`raw-lesson.ts`). */
	raw: boolean;
	/** Also when the list of the folders is damaged. Then nothing writes to it. */
	noFolders: boolean;
}
export const FOR_SYNC: Access = { raw: false, noFolders: false };
export const FOR_REPAIR: Access = { raw: true, noFolders: false };
export const FOR_LEARNER: Access = { raw: true, noFolders: true };

export type FamilyRead = { state: "missing" | "unreadable" | "newer" } | { state: "ok"; family: SyncFamily };

/** One version as it is on the disk. */
export interface Kept extends LocalParts {
	version: SyncVersion;
	/** The lesson that has its jobs. */
	jobsId: string;
	/** Only for a version in the lessons. */
	record?: ChatRecord;
}
export interface Loaded {
	family: SyncFamily;
	kept: Kept[];
	head: FamilyHead | null;
	pending: FamilyBody["pending"];
	/** Null: the list of the folders is damaged. */
	folders: ReadonlyMap<string, LessonFolder> | null;
	stamps: LoadStamps;
}
/** The stamps of the files before the read. They show a write of another program. */
export interface Stamps {
	family: string | null;
	records: ReadonlyMap<string, string | null>;
}
/** Also the places of the lessons in the folders. The learner can move a lesson, and no lesson file changes. */
export interface LoadStamps extends Stamps {
	folders: string;
}
export const folderStamp = (records: readonly string[], folders: ReadonlyMap<string, LessonFolder> | null): string => JSON.stringify(records.map((id) => folders?.get(id) ?? null));
type LoadRead = Exclude<FamilyRead, { state: "ok" }> | ({ state: "ok" } & Loaded);

export const NO_FOLDER: LessonFolder = { value: null, change: 0, by: "computer" };
export const clock = () => ({ now: Date.now(), device: "computer" as const });

// ─── Ids ─────────────────────────────────────────────────────────────────────

/** The family of a lesson record. Only a copy has another id than its family. */
export const familyIdOf = (recordId: string): string => (isCopyId(recordId) ? chatStore.getLesson(recordId)?.conflictOf ?? recordId : recordId);

/** The records of all families in the lessons, the first version first. The file names have the exact ids. */
export function lessonIndex(): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const id of chatIds()) {
		const family = familyIdOf(id);
		const known = out.get(family) ?? [];
		out.set(family, id === family ? [id, ...known] : [...known, id]);
	}
	return out;
}
export const recordIdsOf = (family: string, index = lessonIndex()): string[] => index.get(family) ?? [];

/** True when this computer had the lesson, also when it is in the Trash. For `acceptsFamilyId`. */
export function knowsFamily(id: string): boolean {
	if (!isFileId(id)) return false;
	if (chatIds().includes(id)) return true;
	if (!familyFileIds().includes(id)) return false;
	const read = readHead(id);
	return read.state === "ok" && (read.head.trash.length > 0 || read.head.deletes.some((record) => isOwn(record) || record.heldIds.length > 0));
}

/** The place of the jobs of a version in the Trash. Another version can get the record id. */
export const trashJobsId = (family: string, key: string): string => `trash_${createHash("sha256").update(`${family}\n${key}`).digest("hex").slice(0, 32)}`;

// ─── Read ────────────────────────────────────────────────────────────────────

/** The place of each field of a version in a lesson record. A new field of `MergedVersion` gives a type error here, so nothing loses it. */
const FIELD_OF = {
	messages: "messages", name: "title", createdAt: "createdAt", updatedAt: "updatedAt", kind: "kind", practiceSource: "practiceSource", tree: "tree",
	turns: "turns", extractions: "extractions", sideChats: "sideChats", imageSnapshots: "imageSnapshots", carrier: "sync", relayed: "sync", waits: "sync",
	folder: null, // in the list of the folders
} as const satisfies Record<keyof MergedVersion, keyof ChatRecord | null>;
/** Also the fields that the store makes. All others stay on this computer. */
const VERSION_FIELDS: ReadonlySet<string | null> = new Set([...Object.values(FIELD_OF), "id", "conflictOf", "version"]);
const localOf = (record: ChatRecord): LocalFields => Object.fromEntries(Object.entries(record).filter(([field]) => !VERSION_FIELDS.has(field)));

function keptOf(record: ChatRecord, { own, ...folder }: LessonFolder): Kept {
	if (!isCleanLesson(record)) return { version: versionOfRaw(record, folder), local: {}, raw: record, jobsId: record.id, record };
	const version: MergedVersion = versionOfRecord(record, nameOf(record), folder, own ? {} : markOf(record));
	// The learner can move a lesson of another device to a folder. That is not a new message.
	if (isOwn(version) && waitsForLearner(record)) version.waits = true;
	return { version, local: localOf(record), jobsId: record.id, record };
}

export const stampsOf = (id: string, records: readonly string[]): Stamps => ({ family: familyStamp(id), records: new Map(records.map((record) => [record, chatStamp(record)])) });

/** The order that gives each record its own id again. The folder has another order. */
function inSavedOrder(family: string, live: readonly Kept[]): Kept[] {
	const left = live.map((kept) => ({ kept, compared: comparedOf(kept.version.messages) }));
	const earlier = new Set<string>();
	const out: Kept[] = [];
	while (left.length > 0) {
		const at = out.length === 0 ? 0 : Math.max(0, left.findIndex(({ kept, compared }) => kept.record!.id === copyRecordId(family, compared, earlier)));
		const [{ kept, compared }] = left.splice(at, 1) as [(typeof left)[number]];
		for (const id of compared.ids) earlier.add(id);
		out.push(kept);
	}
	return out;
}

/** The folders of the lessons, or why this app cannot read them. */
export function foldersOrState(): ReadonlyMap<string, LessonFolder> | "unreadable" | "newer" {
	try {
		return readLessonFolders();
	} catch (error) {
		console.error("[sync] the folders of the lessons cannot be read. The app does not change them:", error);
		return isGraphNewer() ? "newer" : "unreadable";
	}
}

export function load(id: string, access: Access): LoadRead {
	if (!isFileId(id) || isCopyId(id) || sameFileId(id, [...chatIds(), ...familyFileIds()]) !== null) return { state: "unreadable" };
	const records = recordIdsOf(id);
	const files = stampsOf(id, records);
	const read = readHead(id);
	if (read.state === "newer" || read.state === "unreadable") return read;
	const head = read.state === "ok" ? read.head : null;
	if (!head && records.length === 0) return { state: "missing" };
	const body = head && readBody(id, head);
	if (head && !body) return { state: "unreadable" };

	const folders = foldersOrState();
	if (typeof folders === "string" && !(access.noFolders && folders === "unreadable")) return { state: folders };
	const folderOf = (recordId: string) => (typeof folders === "string" ? NO_FOLDER : folders.get(recordId) ?? NO_FOLDER);
	const lessons: Kept[] = [];
	for (const recordId of records) {
		const lesson = readChat(recordId);
		if (lesson.state === "missing") continue;
		if (lesson.state !== "ok") return lesson;
		if (lesson.record.id !== recordId) return { state: "unreadable" };
		const kept = keptOf(lesson.record, folderOf(recordId));
		if (kept.raw && !access.raw) return { state: "unreadable" };
		lessons.push(kept);
	}
	// The made-up messages of such a version must never merge with the ones of another device.
	if (!access.raw && [...(body?.trash ?? []), ...(body?.pending?.records ?? [])].some((parts) => parts.raw)) return { state: "unreadable" };
	const live = inSavedOrder(id, lessons);
	const trash = (body?.trash ?? []).map((entry): Kept => ({ ...entry }));
	const days = trash.length > 0 ? readDays() : null;
	const family: SyncFamily = {
		...newFamily(id, live.map((kept) => kept.version)),
		trash: trash.map(({ version }, i) => ({ version, daysLeft: daysLeftOf(head!.trash[i]!, days!) })),
		deletes: head?.deletes ?? [],
		otherTexts: body?.otherTexts ?? [],
	};
	const pending = body?.pending;
	const places = typeof folders === "string" ? null : folders;
	const loaded: Loaded = { family, kept: [...live, ...trash], head, pending, folders: places, stamps: { ...files, folders: folderStamp(records, places) } };
	return { state: "ok", ...(pending ? completed(loaded, pending) : loaded) };
}

/** The state that a stopped write wanted: its versions and the current files, settled again. */
function completed(loaded: Loaded, pending: NonNullable<FamilyBody["pending"]>): Loaded {
	const { family } = loaded;
	const wanted = new Map(pending.records.map((record) => [record.recordId, record.version]));
	const live = loaded.kept.filter((kept) => kept.record).map((kept): Kept => {
		const version = wanted.get(kept.record!.id);
		if (!version) return kept;
		// The folders change after the lesson files. Thus the place of a written lesson can be the one of another version.
		if (trashKey(version) === trashKey(kept.version)) return { ...kept, version: { ...kept.version, folder: version.folder } };
		// The jobs with this id belong to the new version now.
		return { ...kept, jobsId: "" };
	});
	const added = pending.records.map(({ recordId, ...parts }): Kept => ({ ...parts, jobsId: recordId }));
	const days = new Map(family.trash.map((entry) => [trashKey(entry.version), entry.daysLeft]));
	const settled = settleFamily({ ...family, versions: [...live, ...added].map((kept) => kept.version) }, clock());
	const trash = settled.trash.map((entry) => ({ ...entry, daysLeft: entry.daysLeft ?? days.get(trashKey(entry.version)) ?? null }));
	return { ...loaded, family: { ...settled, trash }, kept: [...live, ...added, ...loaded.kept.filter((kept) => !kept.record)] };
}

/** The read for the sync. A lesson that is `unreadable` or `newer` does not sync, and no sync writes to its files. */
export function readFamily(id: string): FamilyRead {
	const read = load(id, FOR_SYNC);
	return read.state === "ok" ? { state: "ok", family: read.family } : read;
}

/** Throws when the learner cannot delete or restore a version of this lesson. */
export function checkFamily(id: string): void {
	const read = load(id, FOR_LEARNER);
	if (read.state === "unreadable" || read.state === "newer") throw new SyncStoreError(read.state);
}

/** A version by its messages. A record id can belong to another version after each change of the family. */
export interface VersionName {
	family: string;
	key: string;
}
/** The version that the learner sees in a lesson file, also while a stopped write waits. Null: no such file. */
export function versionNameOf(recordId: string): VersionName | null {
	const read = readChat(recordId);
	return read.state === "ok" ? { family: familyIdOf(recordId), key: trashKey(keptOf(read.record, NO_FOLDER).version) } : null;
}
/** The keys that the lists sent, each with the stamp of its file. A list thus reads only the files that changed. */
const versionKeys = new Map<string, { stamp: string; key: string }>();
/** The name of the version in a lesson file, for a delete request. Undefined: no such file, or the app cannot read it. */
export function versionKeyOf(recordId: string): string | undefined {
	const stamp = chatStamp(recordId);
	const known = versionKeys.get(recordId);
	if (stamp !== null && known?.stamp === stamp) return known.key;
	const key = stamp === null ? undefined : versionNameOf(recordId)?.key;
	if (stamp === null || key === undefined) versionKeys.delete(recordId);
	else versionKeys.set(recordId, { stamp, key });
	return key;
}
/** True when the version is in the Trash and no write of its family waits. */
export function isInTrash({ family, key }: VersionName): boolean {
	const read = readHead(family);
	return read.state === "ok" && !read.head.pending && read.head.trash.some((entry) => entry.key === key);
}
