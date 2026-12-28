/**
 * The lessons of this computer as families (ADR 0005, sections 2 to 4). A family
 * is all versions of one lesson, its Trash and its delete records. The versions
 * are lesson files (`chats.ts`). All other parts are in the family file
 * (`sync-files.ts`). `@orbitutor/core/sync` has all rules. This file reads and
 * writes only.
 *
 * A write that changes a lesson file first puts the new versions into the family
 * file. Thus a stop between two files loses nothing: `recoverFamilies` completes
 * the write at the next start, and each read before that sees the new state.
 */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ChatRecord } from "@orbitutor/core/contracts";
import { emit } from "@orbitutor/core/events";
import {
	comparedOf, isCopyId, isOwn, isStartOf, newFamily, recordsOf, sameFileId, settleFamily, trashKey, versionOfRecord,
	type Compared, type LeftTrash, type SyncFamily, type SyncVersion, type VersionRecord,
} from "@orbitutor/core/sync/index";
import { chatIds, chatStamp, chatStore, readChat, removeChatFile, writeSyncedChat } from "./chats.ts";
import { jobIdsOf, moveJobs } from "./jobs.ts";
import { isGraphNewer } from "./graph-format.ts";
import { markOf, nameOf, recordSyncOf } from "./record-sync.ts";
import { readLessonFolders, writeLessonFolders, type LessonFolder } from "./source-organization.ts";
import {
	familyFileIds, familyStamp, isFileId, readBody, readHead, removeFamilyFile, writeFamilyFile,
	type FamilyBody, type FamilyHead, type LocalFields, type TrashedRecord,
} from "./sync-files.ts";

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

export type FamilyRead = { state: "missing" | "unreadable" | "newer" } | { state: "ok"; family: SyncFamily };

/** One version as it is on the disk. */
interface Kept {
	version: SyncVersion;
	local: LocalFields;
	/** The lesson that has its jobs. */
	jobsId: string;
	/** Only for a version in the lessons. */
	record?: ChatRecord;
}
interface Loaded {
	family: SyncFamily;
	kept: Kept[];
	head: FamilyHead | null;
	pending: FamilyBody["pending"];
	folders: ReadonlyMap<string, LessonFolder>;
	/** The stamps of all files. They show a write of another program. */
	stamp: string;
}
type LoadRead = Exclude<FamilyRead, { state: "ok" }> | ({ state: "ok" } & Loaded);

const NO_FOLDER: LessonFolder = { value: null, change: 0, by: "computer" };
const clock = () => ({ now: Date.now(), device: "computer" as const });

/** The local calendar day, for the days of the Trash. */
export function localDay(now = new Date()): string {
	const two = (value: number) => String(value).padStart(2, "0");
	return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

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
const trashJobsId = (family: string, key: string): string => `trash_${createHash("sha256").update(`${family}\n${key}`).digest("hex").slice(0, 32)}`;

// ─── Read ────────────────────────────────────────────────────────────────────

/** The fields of a record that a version has, and the ones that the store makes. All others stay on this computer. */
const VERSION_FIELDS: ReadonlySet<string> = new Set([
	"id", "title", "createdAt", "updatedAt", "messages", "imageSnapshots", "kind", "practiceSource", "conflictOf", "tree", "turns", "extractions", "sideChats", "version", "sync",
]);
const localOf = (record: ChatRecord): LocalFields => Object.fromEntries(Object.entries(record).filter(([field]) => !VERSION_FIELDS.has(field)));

function keptOf(record: ChatRecord, { own, ...folder }: LessonFolder): Kept {
	return { version: versionOfRecord(record, nameOf(record), folder, own ? {} : markOf(record)), local: localOf(record), jobsId: record.id, record };
}

const isLesson = (record: ChatRecord, id: string): boolean =>
	record.id === id && typeof record.title === "string" && Array.isArray(record.messages) && record.messages.every((m) => typeof m?.id === "string");

const stampOf = (id: string, records: readonly string[]): string => [familyStamp(id), ...records.map((record) => `${record}:${chatStamp(record)}`)].join(" ");

/** The folders of the lessons, or why this app cannot read them. */
function foldersOrState(): Loaded["folders"] | "unreadable" | "newer" {
	try {
		return readLessonFolders();
	} catch (error) {
		console.error("[sync] the folders of the lessons cannot be read. The app changes no lesson family:", error);
		return isGraphNewer() ? "newer" : "unreadable";
	}
}

function load(id: string): LoadRead {
	if (!isFileId(id) || isCopyId(id) || sameFileId(id, [...chatIds(), ...familyFileIds()]) !== null) return { state: "unreadable" };
	const records = recordIdsOf(id);
	const stamp = stampOf(id, records);
	const read = readHead(id);
	if (read.state === "newer" || read.state === "unreadable") return read;
	const head = read.state === "ok" ? read.head : null;
	if (!head && records.length === 0) return { state: "missing" };
	const body = head && readBody(id, head);
	if (head && !body) return { state: "unreadable" };

	const folders = foldersOrState();
	if (typeof folders === "string") return { state: folders };
	const live: Kept[] = [];
	for (const recordId of records) {
		const lesson = readChat(recordId);
		if (lesson.state === "missing") continue;
		if (lesson.state !== "ok") return lesson;
		if (!isLesson(lesson.record, recordId)) return { state: "unreadable" };
		live.push(keptOf(lesson.record, folders.get(recordId) ?? NO_FOLDER));
	}
	const trash = (body?.trash ?? []).map(({ version, local, jobsId }): Kept => ({ version, local, jobsId }));
	const family: SyncFamily = {
		...newFamily(id, live.map((kept) => kept.version)),
		trash: trash.map(({ version }, i) => ({ version, daysLeft: head!.trash[i]!.daysLeft })),
		deletes: head?.deletes ?? [],
		otherTexts: body?.otherTexts ?? [],
	};
	const pending = body?.pending;
	const loaded: Loaded = { family, kept: [...live, ...trash], head, pending, folders, stamp };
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
	const added = pending.records.map(({ recordId, version, local }): Kept => ({ version, local, jobsId: recordId }));
	const days = new Map(family.trash.map((entry) => [trashKey(entry.version), entry.daysLeft]));
	const settled = settleFamily({ ...family, versions: [...live, ...added].map((kept) => kept.version) }, clock());
	const trash = settled.trash.map((entry) => ({ ...entry, daysLeft: entry.daysLeft ?? days.get(trashKey(entry.version)) ?? null }));
	return { ...loaded, family: { ...settled, trash }, kept: [...live, ...added, ...loaded.kept.filter((kept) => !kept.record)] };
}

/** The read for the sync. A lesson that is `unreadable` or `newer` does not sync, and nothing writes to its files. */
export function readFamily(id: string): FamilyRead {
	const read = load(id);
	return read.state === "ok" ? { state: "ok", family: read.family } : read;
}

// ─── Write ───────────────────────────────────────────────────────────────────

type Origins = readonly (Kept & { compared: Compared })[];
/** The saved version that a new version continues: the longest one, and first one in the lessons. */
function originOf(version: SyncVersion, origins: Origins): Kept | undefined {
	const whole = comparedOf(version.messages);
	return origins.filter((kept) => isStartOf(kept.compared, whole)).sort((a, b) => b.compared.core - a.compared.core || Number(!a.record) - Number(!b.record))[0];
}

function recordFor({ recordId, conflictOf, version }: VersionRecord, local: LocalFields): ChatRecord {
	const { name, createdAt, updatedAt, messages, imageSnapshots, kind, practiceSource, tree, turns, extractions, sideChats } = version;
	const sync = recordSyncOf(version);
	return {
		...local,
		id: recordId,
		title: name.value,
		createdAt,
		updatedAt,
		messages,
		...(imageSnapshots ? { imageSnapshots } : {}),
		...(kind ? { kind } : {}),
		...(practiceSource ? { practiceSource } : {}),
		...(conflictOf ? { conflictOf } : {}),
		...(tree ? { tree } : {}),
		...(turns.length > 0 ? { turns } : {}),
		...(extractions.length > 0 ? { extractions } : {}),
		...(sideChats.length > 0 ? { sideChats } : {}),
		...(sync ? { sync } : {}),
	};
}
/** The parts that decide whether a lesson file must change. */
function sameRecord(next: ChatRecord, saved: ChatRecord | undefined): boolean {
	if (!saved) return false;
	const { version: _version, ...rest } = saved;
	for (const list of ["turns", "extractions", "sideChats"] as const) if (rest[list]?.length === 0) delete rest[list];
	return isDeepStrictEqual(next, rest);
}

/** All changes of the files for the next state of a family. */
interface Plan {
	/** Without the pending versions. */
	file: { head: Parameters<typeof writeFamilyFile>[0]; body: FamilyBody };
	fileChanges: boolean;
	records: { record: ChatRecord; version: SyncVersion; local: LocalFields }[];
	removed: string[];
	folders: Map<string, LessonFolder | null>;
	jobs: Record<string, string>;
}

function planOf(loaded: Loaded, next: SyncFamily): Plan {
	const origins: Origins = loaded.kept.map((kept) => ({ ...kept, compared: comparedOf(kept.version.messages) }));
	const live = loaded.kept.filter((kept) => kept.record);
	const saved = new Map(live.map((kept) => [kept.record!.id, kept.record!]));
	const targets = recordsOf(next).map((target) => ({ ...target, local: originOf(target.version, origins)?.local ?? {} }));
	const ids = new Set(targets.map((target) => target.recordId));
	const removed = [...saved.keys()].filter((id) => !ids.has(id));

	const folders = new Map<string, LessonFolder | null>(removed.filter((id) => loaded.folders.has(id)).map((id) => [id, null]));
	for (const { recordId, version } of targets) {
		const { own, ...folder } = loaded.folders.get(recordId) ?? NO_FOLDER;
		if (!isDeepStrictEqual(folder, version.folder) || (own && !isOwn(version))) folders.set(recordId, version.folder);
	}

	const trash = next.trash.map(({ version }): TrashedRecord => ({ version, local: originOf(version, origins)?.local ?? {}, jobsId: trashJobsId(next.id, trashKey(version)) }));
	const head = {
		id: next.id,
		deletes: next.deletes,
		trash: next.trash.map(({ version, daysLeft }) => ({
			key: trashKey(version), name: version.name.value, ...(version.kind ? { kind: version.kind } : {}), createdAt: version.createdAt, updatedAt: version.updatedAt, daysLeft,
			...(version.carrier === undefined ? {} : { carrier: version.carrier }),
		})),
		countedOn: next.trash.length === 0 ? null : (loaded.head?.countedOn ?? localDay()),
		...(loaded.head?.erasing ? { erasing: loaded.head.erasing } : {}),
	};
	const before = loaded.family;
	return {
		file: { head, body: { trash, otherTexts: next.otherTexts } },
		fileChanges: loaded.pending !== undefined || !isDeepStrictEqual([before.deletes, before.trash, before.otherTexts], [next.deletes, next.trash, next.otherTexts]),
		records: targets.map((target) => ({ record: recordFor(target, target.local), version: target.version, local: target.local })).filter(({ record }) => !sameRecord(record, saved.get(record.id))),
		removed,
		folders,
		jobs: jobPlan(loaded, targets, trash),
	};
}

/** The new lesson of each job. The finished jobs of a version go with it, also into the Trash and back. */
function jobPlan({ kept }: Loaded, targets: readonly VersionRecord[], trash: readonly TrashedRecord[]): Record<string, string> {
	const places = [...targets.map(({ version, recordId }) => ({ whole: comparedOf(version.messages), id: recordId })), ...trash.map(({ version, jobsId }) => ({ whole: comparedOf(version.messages), id: jobsId }))];
	const moves = new Map<string, string>();
	for (const { version, jobsId } of kept) {
		const compared = comparedOf(version.messages);
		const place = places.find(({ whole }) => isStartOf(compared, whole));
		if (place && place.id !== jobsId) moves.set(jobsId, place.id);
	}
	if (moves.size === 0) return {};
	return Object.fromEntries([...jobIdsOf(new Set(moves.keys()))].flatMap(([from, jobs]) => jobs.map((job) => [job, moves.get(from)!])));
}

/** A new file must not take the place of a file that is not a part of this family. */
function checkIds(plan: Plan, loaded: Loaded): void {
	const own = new Set(loaded.kept.flatMap((kept) => (kept.record ? [kept.record.id] : [])));
	const existing = chatIds();
	for (const { record } of plan.records) {
		if (own.has(record.id)) continue;
		if (!isFileId(record.id) || existing.includes(record.id) || sameFileId(record.id, existing) !== null) throw new SyncStoreError("id");
	}
}

function save(loaded: Loaded, next: SyncFamily): void {
	const { family, pending } = loaded;
	// The jobs of a stopped write first: the new plan reads their current place.
	if (pending) moveJobs(pending.jobs);
	const plan = planOf(loaded, next);
	checkIds(plan, loaded);
	const { head, body } = plan.file;
	const hasFile = head.trash.length > 0 || head.deletes.length > 0 || body.otherTexts.length > 0 || head.erasing !== undefined;
	const changesLessons = plan.records.length > 0 || plan.removed.length > 0 || plan.folders.size > 0 || Object.keys(plan.jobs).length > 0;
	if (changesLessons) {
		// One lesson file alone is complete with its rename. Each other write needs the versions in the family file first.
		const isOneFile = plan.records.length === 1 && !plan.fileChanges && plan.removed.length === 0 && plan.folders.size === 0 && Object.keys(plan.jobs).length === 0;
		if (!isOneFile) writeFamilyFile(head, { ...body, pending: { records: plan.records.map(({ record, version, local }) => ({ recordId: record.id, version, local })), jobs: plan.jobs } });
		for (const { record } of plan.records) writeSyncedChat(record);
		for (const id of plan.removed) removeChatFile(id);
		if (plan.folders.size > 0) writeLessonFolders(plan.folders, Date.now());
		moveJobs(plan.jobs);
		if (isOneFile) return announce(plan);
	} else if (!plan.fileChanges) return;
	if (hasFile) writeFamilyFile(head, body);
	else removeFamilyFile(family.id);
	announce(plan);
}

function announce({ records, removed }: Plan): void {
	if (records.length === 0 && removed.length === 0) return;
	for (const { record } of records) emit("record-changed", { chatId: record.id });
	emit("chats-changed", {});
}

function emptyLoad(id: string): Loaded {
	const folders = foldersOrState();
	if (typeof folders === "string") throw new SyncStoreError(folders);
	return { family: newFamily(id), kept: [], head: null, pending: undefined, folders, stamp: stampOf(id, []) };
}

const TRIES = 3;
/**
 * One change of a family: read, `update`, write, with no `await`. `update` gets
 * null for an unknown lesson. It can run again when another program changed the
 * files, so it must have no other effect. Throws `SyncStoreError` or the error
 * of the disk. Then all messages are still in a lesson, in the Trash or in the
 * family file.
 */
export function updateFamily(id: string, update: (family: SyncFamily | null) => SyncFamily): SyncFamily {
	for (let tries = 0; tries < TRIES; tries++) {
		const read = load(id);
		if (read.state === "unreadable" && isFileId(id) && sameFileId(id, [...chatIds(), ...familyFileIds()]) !== null) throw new SyncStoreError("id");
		if (read.state === "unreadable" || read.state === "newer") throw new SyncStoreError(read.state);
		const loaded = read.state === "ok" ? read : emptyLoad(id);
		const next = update(read.state === "ok" ? read.family : null);
		if (stampOf(id, recordIdsOf(id)) !== loaded.stamp) continue;
		save(loaded, next);
		return next;
	}
	throw new SyncStoreError("busy");
}

/** Completes the writes that a stop of the app interrupted. One bad family stops no other one. Gives the number of failures. */
export function recoverFamilies(): number {
	let failed = 0;
	for (const id of familyFileIds()) {
		const read = readHead(id);
		if (read.state !== "ok" || !read.head.pending) continue;
		try {
			updateFamily(id, (family) => family ?? newFamily(id));
		} catch (error) {
			failed++;
			console.error(`[sync] the last write of family ${id} is not complete. The app tries again at its next start:`, error);
		}
	}
	return failed;
}

// ─── Out of the Trash ────────────────────────────────────────────────────────

/**
 * Removes versions from the Trash. `leave` is `passTrashDay`, `emptyTrash` or a
 * part of them. Their ideas stay in the graph files until `finishErasing`
 * (`sync-erase.ts`), so the head keeps the ids of their messages.
 */
export function leaveTrash(id: string, leave: (family: SyncFamily) => LeftTrash, countedOn?: string): number {
	const read = load(id);
	if (read.state === "missing") return 0;
	if (read.state !== "ok") throw new SyncStoreError(read.state);
	// A stopped write is complete before something leaves the Trash.
	if (read.pending) {
		save(read, read.family);
		return leaveTrash(id, leave, countedOn);
	}
	if (!read.head) return 0;
	const { family, left } = leave(read.family);
	const erasing = left.map((version) => ({
		messageIds: version.messages.map((m) => m.id),
		jobsId: trashJobsId(id, trashKey(version)),
		...(version.carrier === undefined ? {} : { carrier: version.carrier }),
	}));
	const { file } = planOf(read, family);
	writeFamilyFile(
		{ ...file.head, countedOn: countedOn ?? file.head.countedOn, ...(left.length > 0 ? { erasing: [...(read.head.erasing ?? []), ...erasing] } : {}) },
		file.body,
	);
	return left.length;
}
