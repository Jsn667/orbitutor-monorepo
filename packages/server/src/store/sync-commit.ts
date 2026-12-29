/**
 * The write of one family (ADR 0005, section 3): all changes of its files, in
 * the sequence that loses nothing when the app stops between two of them.
 *
 * `sync-records.ts` makes a `FamilyWrite`. A worker can put the new files on the
 * disk first (`readyWrite`). Then `commitWrite` only gives them their names, so
 * the server does not wait for a large lesson.
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { emit } from "@orbitutor/core/events";
import { writeReadyFile, type NewFile } from "./atomic-write.ts";
import { chatStamp, putSyncedChat, removeChatFile, syncChatsFolder } from "./chats.ts";
import { moveJobs } from "./jobs.ts";
import { writeLessonFolders, type LessonFolder } from "./source-organization.ts";
import { familyStamp, putFamilyFile, removeFamilyFile, removeFamilyTemps, SYNC_DIR, syncFamilies } from "./sync-files.ts";
import type { LoadStamps } from "./sync-load.ts";

/** Another program changed a file between the read and the write of a family. The caller reads again. */
export class Changed extends Error {}

/** All changes of the files for the next state of a family. It can go from a worker to the server. */
export interface FamilyWrite {
	id: string;
	/** The files that the new state comes from. */
	stamps: LoadStamps;
	/** The family file while the lesson files change. It has their new versions. Undefined: one lesson file alone changes, or none. */
	pending?: NewFile;
	/** The family file at the end. Null: the family needs no file. Undefined: the file does not change. */
	last?: NewFile | null;
	records: { id: string; file: NewFile }[];
	removed: string[];
	folders: Map<string, LessonFolder | null>;
	/** The new lesson of each job. */
	jobs: Record<string, string>;
}

const filesOf = ({ pending, last, records }: FamilyWrite): NewFile[] => [...(pending ? [pending] : []), ...records.map((record) => record.file), ...(last ? [last] : [])];
export const changesNothing = (write: FamilyWrite): boolean => write.last === undefined && write.records.length === 0;

const READY_DIR = path.join(/* turbopackIgnore: true */ SYNC_DIR, "ready");
/** The name of a new folder for `readyWrite`. */
export const readyFolder = (): string => path.join(/* turbopackIgnore: true */ READY_DIR, randomUUID());
export const removeReady = (folder: string): void => fs.rmSync(folder, { recursive: true, force: true });
/** Removes the folders that a stop of the app left. One work item needs less than an hour. */
export function cleanReady(now = Date.now()): void {
	const names = fs.existsSync(READY_DIR) ? fs.readdirSync(/* turbopackIgnore: true */ READY_DIR) : [];
	for (const name of names) {
		const folder = path.join(/* turbopackIgnore: true */ READY_DIR, name);
		const stat = fs.statSync(folder, { throwIfNoEntry: false });
		if (stat && Math.abs(now - stat.mtimeMs) > 60 * 60 * 1000) removeReady(folder);
	}
}

/** Writes each new file to `folder`. No file of a lesson changes. The folder must be on the disk of the lessons. */
export function readyWrite(write: FamilyWrite, folder: string): FamilyWrite {
	const ready = (content: NewFile): NewFile => {
		if ("ready" in content) return content;
		const file = path.join(/* turbopackIgnore: true */ folder, randomUUID());
		writeReadyFile(file, content.parts());
		return { ready: file };
	};
	return {
		...write,
		...(write.pending ? { pending: ready(write.pending) } : {}),
		records: write.records.map((record) => ({ ...record, file: ready(record.file) })),
		...(write.last ? { last: ready(write.last) } : {}),
	};
}

/**
 * Changes the files. It has no `await`. Throws `Changed`, or the error of the
 * disk. Then all messages are still in a lesson, in the Trash or in the family file.
 */
export function commitWrite(write: FamilyWrite): void {
	const { id: family, stamps, records, removed, pending, last } = write;
	// A ready file can go away with a clean-up. This check is before the first change.
	for (const file of filesOf(write)) if ("ready" in file && !fs.existsSync(/* turbopackIgnore: true */ file.ready)) throw new Changed();
	let familyNow = stamps.family;
	/** Another program can write at each time, so the check is directly before each change. */
	const change = (work: () => void) => {
		if (familyStamp(family) !== familyNow) throw new Changed();
		work();
		familyNow = familyStamp(family);
	};
	const checkRecord = (id: string) => {
		if (chatStamp(id) !== (stamps.records.get(id) ?? null)) throw new Changed();
	};
	const finish = () => {
		if (last === undefined) return;
		change(() => {
			if (last) return putFamilyFile(family, last);
			removeFamilyFile(family);
			removeFamilyTemps();
		});
	};
	if (records.length === 0 && !pending) return finish();
	if (pending) {
		change(() => putFamilyFile(family, pending));
		syncFamilies();
	}
	try {
		for (const { id, file } of records) {
			checkRecord(id);
			putSyncedChat(id, file);
		}
		if (pending && records.length > 0) syncChatsFolder();
		for (const id of removed) {
			checkRecord(id);
			removeChatFile(id);
		}
	} catch (error) {
		announce(write); // some files can be new already
		throw error;
	}
	try {
		if (pending) finishLate(write, finish);
	} finally {
		announce(write);
	}
}

/**
 * The lesson files are complete, so for the learner the change is done. The
 * family file still has `pending`, and each read sees the new state. Thus a
 * failure here is no error: `recoverFamilies` does the rest later.
 */
function finishLate({ id, removed, folders, jobs }: FamilyWrite, finish: () => void): void {
	try {
		if (removed.length > 0) syncChatsFolder();
		if (folders.size > 0) writeLessonFolders(folders, Date.now());
		moveJobs(jobs);
		finish();
	} catch (error) {
		if (error instanceof Changed) throw error;
		console.error(`[sync] the end of a write of family ${id} did not work. The app does it later:`, error);
	}
}

function announce({ records, removed }: FamilyWrite): void {
	if (records.length === 0 && removed.length === 0) return;
	for (const { id } of records) emit("record-changed", { chatId: id });
	emit("chats-changed", {});
}
