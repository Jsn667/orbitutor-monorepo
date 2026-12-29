/**
 * The family files of the sync (ADR 0005, sections 3 and 4):
 * `<dataDir>/sync/families/<family>.jsonl`. A lesson that was never in the Trash
 * and has no delete record has no such file.
 *
 * The first line is the head: the delete records and a short list of the Trash.
 * The app reads the heads of all families often, for example to hide the ideas
 * of deleted lessons. Each other line is one large part, for example one version
 * in the Trash. Thus a Trash of 200 MB does not stop the start of the app.
 *
 * This file knows only the form of the file. `sync-records.ts` has the rules.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "#server/config.ts";
import type { ChatRecord } from "@orbitutor/core/contracts";
import type { DeleteRecord, Mark, OtherText, SyncVersion } from "@orbitutor/core/sync/index";
import { putFileSync, removeLeftoverTemps, removeLeftoverTempsIn, syncFolder, writeFileAtomicSync, type NewFile } from "./atomic-write.ts";

export const SYNC_DIR = path.join(/* turbopackIgnore: true */ PATHS.data, "sync");
/** The marks of the lessons whose practice results are not in the ledger yet (`practice-marks.ts`). */
export const PRACTICE_MARKS_DIR = path.join(/* turbopackIgnore: true */ SYNC_DIR, "practice");
const FAMILIES_DIR = path.join(/* turbopackIgnore: true */ SYNC_DIR, "families");
const SUFFIX = ".jsonl";
const FAMILY_FILE_VERSION = 1;

/** The fields of a lesson record that do not sync: the settings, and the ones that this app does not know. */
export type LocalFields = Record<string, unknown>;

/** What a list of the Trash shows of one version, without its messages. */
export interface TrashEntry {
	/** `trashKey` of the version. */
	key: string;
	name: string;
	kind?: ChatRecord["kind"];
	createdAt: string;
	updatedAt: string;
	/** Null: the learner did not select "OK" on the notice yet. */
	daysLeft: number | null;
	/** The device that sent the version. A version of the learner has none. */
	carrier?: string;
}
/** The same in the head. `until` is the number of the day at which the version ends (`sync-days.ts`). */
export interface SavedEntry extends Omit<TrashEntry, "daysLeft"> {
	/** Null: the learner did not select "OK" on the notice yet. */
	until: number | null;
}
/** A version that left the Trash. Only its ids are necessary to erase its ideas. */
export interface ErasedVersion extends Mark {
	messageIds: string[];
	/** Its jobs go away too. */
	jobsId: string;
}
export interface FamilyHead {
	version: number;
	id: string;
	deletes: DeleteRecord[];
	trash: SavedEntry[];
	/** A write of more than one lesson file did not end. */
	pending?: true;
	/** The ideas of these versions must still leave the graph files. */
	erasing?: ErasedVersion[];
	/** The bytes after the head. Another number shows a damaged file. */
	size: number;
}
/** What the lesson file has more than the version. */
export interface LocalParts {
	local: LocalFields;
	/** Only for a lesson that the rules cannot read (`raw-lesson.ts`): its complete record, as it is. */
	raw?: ChatRecord;
}
export interface TrashedRecord extends LocalParts {
	version: SyncVersion;
	/** The place of its jobs while it is in the Trash. */
	jobsId: string;
}
export interface PendingRecord extends LocalParts {
	recordId: string;
	version: SyncVersion;
}
/** The large parts. */
export interface FamilyBody {
	/** In the order of `head.trash`. */
	trash: TrashedRecord[];
	otherTexts: OtherText[];
	/** The lessons that a write puts in their files, and the new lesson of each job. */
	pending?: { records: PendingRecord[]; jobs: Record<string, string> };
}
export type HeadRead = { state: "missing" | "unreadable" | "newer" } | { state: "ok"; head: FamilyHead };

/** The form of each id that can be a file name. */
export const isFileId = (id: string): boolean => /^[A-Za-z0-9_-]{1,128}$/.test(id);

function familyFile(id: string): string {
	if (!isFileId(id)) throw new Error("Invalid lesson family id");
	return path.join(/* turbopackIgnore: true */ FAMILIES_DIR, `${id}${SUFFIX}`);
}

/** The exact ids of the family files. */
export function familyFileIds(): string[] {
	try {
		return fs.readdirSync(/* turbopackIgnore: true */ FAMILIES_DIR).filter((name) => name.endsWith(SUFFIX)).map((name) => name.slice(0, -SUFFIX.length));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

/** The time of the last change of a family file. The view of the graph can change with it. */
export const familiesChangedAt = (): number => fs.statSync(/* turbopackIgnore: true */ FAMILIES_DIR, { throwIfNoEntry: false })?.mtimeMs ?? 0;

// ─── The head ────────────────────────────────────────────────────────────────

const NEW_LINE = 0x0a;
const CHUNK = 64 * 1024;

/** The first line of an open file, or null. */
function firstLine(fd: number): Buffer | null {
	const parts: Buffer[] = [];
	for (let at = 0; ; at += CHUNK) {
		const chunk = Buffer.alloc(CHUNK);
		const size = fs.readSync(fd, chunk, 0, CHUNK, at);
		const end = chunk.subarray(0, size).indexOf(NEW_LINE);
		parts.push(chunk.subarray(0, end < 0 ? size : end));
		if (end >= 0) return Buffer.concat(parts);
		if (size === 0) return null;
	}
}

const isList = Array.isArray;
const isDelete = (value: unknown): value is DeleteRecord => {
	const record = value as Partial<DeleteRecord> | null;
	return typeof record?.id === "string" && isList(record.messageIds) && isList(record.heldIds) && typeof record.cancelled === "boolean" && (record.mode === "preserve-graph" || record.mode === "delete-nodes");
};

function parseHead(id: string, line: Buffer | null, rest: number): HeadRead {
	if (!line) return { state: "unreadable" };
	let head: Partial<FamilyHead> | null;
	try {
		head = JSON.parse(line.toString("utf8")) as Partial<FamilyHead> | null;
	} catch {
		return { state: "unreadable" };
	}
	if (typeof head?.version === "number" && head.version > FAMILY_FILE_VERSION) return { state: "newer" };
	// The id inside the file: on macOS and Windows, two ids that differ only in their case are one file.
	const isGood = head?.version === FAMILY_FILE_VERSION && head.id === id && head.size === rest && isList(head.deletes) && head.deletes.every(isDelete) && isList(head.trash);
	return isGood ? { state: "ok", head: head as FamilyHead } : { state: "unreadable" };
}

/** The heads in memory, each with the stamp of its file. A write replaces the file, so the stamp changes. */
const heads = new Map<string, { stamp: string; read: HeadRead }>();

/** The stamp of a family file, or null when there is none. */
export function familyStamp(id: string): string | null {
	const stat = fs.statSync(/* turbopackIgnore: true */ familyFile(id), { bigint: true, throwIfNoEntry: false });
	return stat ? `${stat.ino}:${stat.size}:${stat.mtimeNs}` : null;
}

/** The caller must not change the answer. */
export function readHead(id: string): HeadRead {
	const stamp = familyStamp(id);
	if (stamp === null) {
		heads.delete(id);
		return { state: "missing" };
	}
	const known = heads.get(id);
	if (known?.stamp === stamp) return known.read;
	let read: HeadRead;
	try {
		const fd = fs.openSync(/* turbopackIgnore: true */ familyFile(id), "r");
		try {
			const line = firstLine(fd);
			read = parseHead(id, line, fs.fstatSync(fd).size - (line?.length ?? 0) - 1);
		} finally {
			fs.closeSync(fd);
		}
	} catch (error) {
		// The disk can refuse a read for a short time. The next call reads again.
		console.error(`[sync] the family file ${id} cannot be read: ${(error as NodeJS.ErrnoException).code ?? "error"}`);
		return { state: "unreadable" };
	}
	if (read.state !== "ok") console.error(`[sync] the family file ${id} is ${read.state}. The app does not change it.`);
	heads.set(id, { stamp, read });
	return read;
}

// ─── The large parts ─────────────────────────────────────────────────────────

/** A line of the body has one part. The key says which one. */
type BodyLine = { trash: TrashedRecord } | { otherText: OtherText } | { pending: PendingRecord } | { jobs: Record<string, string> };

/** Null: the file is damaged. */
export function readBody(id: string, head: FamilyHead): FamilyBody | null {
	const body: FamilyBody = { trash: [], otherTexts: [] };
	const pending: NonNullable<FamilyBody["pending"]> = { records: [], jobs: {} };
	try {
		const bytes = fs.readFileSync(/* turbopackIgnore: true */ familyFile(id));
		let at = bytes.indexOf(NEW_LINE) + 1;
		while (at < bytes.length) {
			const end = bytes.indexOf(NEW_LINE, at);
			if (end < 0) return null;
			const line = JSON.parse(bytes.toString("utf8", at, end)) as BodyLine;
			if ("trash" in line) body.trash.push(line.trash);
			else if ("otherText" in line) body.otherTexts.push(line.otherText);
			else if ("pending" in line) pending.records.push(line.pending);
			else if ("jobs" in line) pending.jobs = line.jobs;
			at = end + 1;
		}
	} catch {
		return null;
	}
	if (body.trash.length !== head.trash.length) return null;
	return head.pending ? { ...body, pending } : body;
}

const text = (value: unknown): Buffer => Buffer.from(`${JSON.stringify(value)}\n`, "utf8");

/** The bytes of a complete family file. */
export function familyFileParts(head: Omit<FamilyHead, "version" | "size" | "pending">, { trash, otherTexts, pending }: FamilyBody): Buffer[] {
	const lines: BodyLine[] = [...trash.map((record) => ({ trash: record })), ...otherTexts.map((otherText) => ({ otherText }))];
	if (pending) lines.push(...pending.records.map((record) => ({ pending: record })), { jobs: pending.jobs });
	const body = lines.map(text);
	const size = body.reduce((sum, part) => sum + part.length, 0);
	return [text({ version: FAMILY_FILE_VERSION, ...head, ...(pending ? { pending: true } : {}), size }), ...body];
}

/** Puts a complete family file in its place. No fallback that writes directly into the file. */
export function putFamilyFile(id: string, content: NewFile): void {
	if (fs.mkdirSync(/* turbopackIgnore: true */ FAMILIES_DIR, { recursive: true, mode: 0o700 })) for (const folder of [SYNC_DIR, PATHS.data]) syncFolder(folder);
	putFileSync(familyFile(id), content, { mode: 0o600 });
	removeLeftoverTemps(familyFile(id)); // the parts of a stopped write would keep an erased lesson on the disk
}

/** Writes a new head, and copies the large parts as they are. For many files, call `removeFamilyTemps` one time after it. */
export function writeHead(head: FamilyHead): void {
	const bytes = fs.readFileSync(/* turbopackIgnore: true */ familyFile(head.id));
	writeFileAtomicSync(familyFile(head.id), [text(head), bytes.subarray(bytes.indexOf(NEW_LINE) + 1)], { mode: 0o600 });
}
export const removeFamilyTemps = (): void => removeLeftoverTempsIn(FAMILIES_DIR);
/** The names of the family files are on the disk. Call it before another copy of a lesson goes away. */
export const syncFamilies = (): void => syncFolder(FAMILIES_DIR);

/** Also call `removeFamilyTemps`, one time for all files. */
export function removeFamilyFile(id: string): void {
	try {
		fs.unlinkSync(familyFile(id));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}
