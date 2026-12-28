/**
 * The lessons of this computer as families (ADR 0005, sections 2 to 4). A family
 * is all versions of one lesson, its Trash and its delete records. The versions
 * are lesson files (`chats.ts`). All other parts are in the family file
 * (`sync-files.ts`). `@orbitutor/core/sync` has all rules, `sync-load.ts` reads,
 * and this file writes.
 *
 * A write that changes a lesson file first puts the new versions into the family
 * file. Thus a stop between two files loses nothing: `recoverFamilies` completes
 * the write at the next start, and each read before that sees the new state.
 */
import { isDeepStrictEqual } from "node:util";
import type { ChatRecord } from "@orbitutor/core/contracts";
import { emit } from "@orbitutor/core/events";
import { comparedOf, isOwn, isStartOf, newFamily, recordsOf, sameFileId, trashKey, type Compared, type LeftTrash, type SyncFamily, type SyncVersion, type VersionRecord } from "@orbitutor/core/sync/index";
import { chatIds, chatStamp, removeChatFile, syncChatsFolder, writeSyncedChat } from "./chats.ts";
import { jobIdsOf, moveJobs } from "./jobs.ts";
import { recordSyncOf } from "./record-sync.ts";
import { writeLessonFolders, type LessonFolder } from "./source-organization.ts";
import { countDay, daysLeftOf, localDay, readDays, untilOfOld } from "./sync-days.ts";
import { familyFileIds, familyStamp, isFileId, readHead, removeFamilyFile, removeFamilyTemps, syncFamilies, writeFamilyFile, type FamilyBody, type LocalParts, type TrashedRecord } from "./sync-files.ts";
import { FOR_LEARNER, FOR_REPAIR, FOR_SYNC, foldersOrState, load, NO_FOLDER, recordIdsOf, stampsOf, SyncStoreError, trashJobsId, type Access, type Kept, type Loaded, type Stamps } from "./sync-load.ts";

/** Another program changed a file between the read and the write of a family. The caller reads again. */
class Changed extends Error {}

type Origins = readonly (Kept & { compared: Compared })[];
/** The saved version that a new version continues: the longest one, and first one in the lessons. */
function originOf(version: SyncVersion, origins: Origins): Kept | undefined {
	const whole = comparedOf(version.messages);
	return origins.filter((kept) => isStartOf(kept.compared, whole)).sort((a, b) => b.compared.core - a.compared.core || Number(!a.record) - Number(!b.record))[0];
}

function recordFor({ recordId, conflictOf, version }: VersionRecord, { local, raw }: LocalParts): ChatRecord {
	if (raw) {
		const { conflictOf: _old, version: _version, ...rest } = raw;
		return { ...rest, id: recordId, ...(conflictOf ? { conflictOf } : {}) };
	}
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
	records: { record: ChatRecord; version: SyncVersion; parts: LocalParts }[];
	removed: string[];
	folders: Map<string, LessonFolder | null>;
	jobs: Record<string, string>;
}

function planOf(loaded: Loaded, next: SyncFamily): Plan {
	const origins: Origins = loaded.kept.map((kept) => ({ ...kept, compared: comparedOf(kept.version.messages) }));
	const live = loaded.kept.filter((kept) => kept.record);
	const saved = new Map(live.map((kept) => [kept.record!.id, kept.record!]));
	const partsOf = (version: SyncVersion): LocalParts => {
		const origin = originOf(version, origins);
		const isIt = origin !== undefined && trashKey(origin.version) === trashKey(version);
		return { local: origin?.local ?? {}, ...(isIt && origin.raw ? { raw: origin.raw } : {}) };
	};
	const targets = recordsOf(next).map((target) => ({ ...target, parts: partsOf(target.version) }));
	const ids = new Set(targets.map((target) => target.recordId));
	const removed = [...saved.keys()].filter((id) => !ids.has(id));

	const folders = new Map<string, LessonFolder | null>(removed.filter((id) => loaded.folders?.has(id)).map((id) => [id, null]));
	if (loaded.folders) for (const { recordId, version } of targets) {
		const { own, ...folder } = loaded.folders.get(recordId) ?? NO_FOLDER;
		if (!isDeepStrictEqual(folder, version.folder) || (own && !isOwn(version))) folders.set(recordId, version.folder);
	}

	const trash = next.trash.map(({ version }): TrashedRecord => ({ version, ...partsOf(version), jobsId: trashJobsId(next.id, trashKey(version)) }));
	const ends = endsOf(loaded, next);
	const head = {
		id: next.id,
		deletes: next.deletes,
		trash: next.trash.map(({ version }, i) => ({
			key: trashKey(version), name: version.name.value, ...(version.kind ? { kind: version.kind } : {}), createdAt: version.createdAt, updatedAt: version.updatedAt, until: ends[i]!,
			...(version.carrier === undefined ? {} : { carrier: version.carrier }),
		})),
		...(loaded.head?.erasing ? { erasing: loaded.head.erasing } : {}),
	};
	const before = loaded.family;
	return {
		file: { head, body: { trash, otherTexts: next.otherTexts } },
		fileChanges: loaded.pending !== undefined || !isDeepStrictEqual([before.deletes, before.trash, before.otherTexts], [next.deletes, next.trash, next.otherTexts]),
		records: targets.map((target) => ({ record: recordFor(target, target.parts), version: target.version, parts: target.parts })).filter(({ record }) => !sameRecord(record, saved.get(record.id))),
		removed,
		folders,
		jobs: jobPlan(loaded, targets, trash),
	};
}

/** The day number at which each version in the Trash ends. An entry that did not change keeps its number. */
function endsOf({ head }: Loaded, next: SyncFamily): (number | null)[] {
	if (next.trash.length === 0) return [];
	const before = readDays();
	const saved = new Map((head?.trash ?? []).map((entry) => [entry.key, entry]));
	const same = next.trash.map(({ version, daysLeft }) => {
		const entry = saved.get(trashKey(version));
		return entry && daysLeftOf(entry, before) === daysLeft ? entry : undefined;
	});
	const today = localDay();
	// The day of the delete counts before the new versions come. Thus they keep all their days.
	const days = next.trash.some((entry, i) => entry.daysLeft !== null && !same[i]) ? countDay(today) : before;
	return next.trash.map(({ daysLeft }, i) => (same[i] ? untilOfOld(same[i], head!, days, today) : daysLeft === null ? null : days.count + daysLeft));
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
	const { family, pending, stamps } = loaded;
	// The jobs of a stopped write first: the new plan reads their current place.
	if (pending) moveJobs(pending.jobs);
	const plan = planOf(loaded, next);
	checkIds(plan, loaded);
	const { head, body } = plan.file;
	const hasFile = head.trash.length > 0 || head.deletes.length > 0 || body.otherTexts.length > 0 || head.erasing !== undefined;
	let familyNow = stamps.family;
	/** Another program can write at each time, so the check is directly before each change. */
	const write = (change: () => void) => {
		if (familyStamp(family.id) !== familyNow) throw new Changed();
		change();
		familyNow = familyStamp(family.id);
	};
	const checkRecord = (id: string) => {
		if (chatStamp(id) !== (stamps.records.get(id) ?? null)) throw new Changed();
	};
	const finish = () => write(() => {
		if (hasFile) return writeFamilyFile(head, body);
		removeFamilyFile(family.id);
		removeFamilyTemps();
	});
	const changesLessons = plan.records.length > 0 || plan.removed.length > 0 || plan.folders.size > 0 || Object.keys(plan.jobs).length > 0;
	if (!changesLessons) {
		if (plan.fileChanges) finish();
		return;
	}
	// One lesson file alone is complete with its rename. Each other write needs the versions in the family file first.
	const isOneFile = plan.records.length === 1 && !plan.fileChanges && plan.removed.length === 0 && plan.folders.size === 0 && Object.keys(plan.jobs).length === 0;
	if (!isOneFile) {
		write(() => writeFamilyFile(head, { ...body, pending: { records: plan.records.map(({ record, version, parts }) => ({ recordId: record.id, version, ...parts })), jobs: plan.jobs } }));
		syncFamilies();
	}
	try {
		for (const { record } of plan.records) {
			checkRecord(record.id);
			writeSyncedChat(record);
		}
		if (!isOneFile && plan.records.length > 0) syncChatsFolder();
		for (const id of plan.removed) {
			checkRecord(id);
			removeChatFile(id);
		}
	} catch (error) {
		announce(plan); // some files can be new already
		throw error;
	}
	try {
		if (!isOneFile) finishLate(plan, finish);
	} finally {
		announce(plan);
	}
}

/**
 * The lesson files are complete, so for the learner the change is done. The
 * family file still has `pending`, and each read sees the new state. Thus a
 * failure here is no error: `recoverFamilies` does the rest later.
 */
function finishLate(plan: Plan, finish: () => void): void {
	try {
		if (plan.removed.length > 0) syncChatsFolder();
		if (plan.folders.size > 0) writeLessonFolders(plan.folders, Date.now());
		moveJobs(plan.jobs);
		finish();
	} catch (error) {
		if (error instanceof Changed) throw error;
		console.error(`[sync] the end of a write of family ${plan.file.head.id} did not work. The app does it later:`, error);
	}
}

function announce({ records, removed }: Plan): void {
	if (records.length === 0 && removed.length === 0) return;
	for (const { record } of records) emit("record-changed", { chatId: record.id });
	emit("chats-changed", {});
}

function emptyLoad(id: string): Loaded {
	const folders = foldersOrState();
	if (typeof folders === "string") throw new SyncStoreError(folders);
	return { family: newFamily(id), kept: [], head: null, pending: undefined, folders, stamps: stampsOf(id, []) };
}
const isSame = (a: Stamps, b: Stamps): boolean => a.family === b.family && a.records.size === b.records.size && [...a.records].every(([id, stamp]) => b.records.get(id) === stamp);

const TRIES = 3;
/**
 * One change of a family: read, `update`, write, with no `await`. `update` gets
 * null for an unknown lesson. It can run again when another program changed the
 * files, also after a part of the write, so it must have no other effect and must
 * accept its own result. Throws `SyncStoreError` or the error of the disk. Then
 * all messages are still in a lesson, in the Trash or in the family file.
 */
function change(id: string, access: Access, update: (family: SyncFamily | null) => SyncFamily): SyncFamily {
	for (let tries = 0; tries < TRIES; tries++) {
		const read = load(id, access);
		if (read.state === "unreadable" && isFileId(id) && sameFileId(id, [...chatIds(), ...familyFileIds()]) !== null) throw new SyncStoreError("id");
		if (read.state === "unreadable" || read.state === "newer") throw new SyncStoreError(read.state);
		const loaded = read.state === "ok" ? read : emptyLoad(id);
		const next = update(read.state === "ok" ? read.family : null);
		if (!isSame(stampsOf(id, recordIdsOf(id)), loaded.stamps)) continue;
		try {
			save(loaded, next);
			return next;
		} catch (error) {
			if (!(error instanceof Changed)) throw error;
		}
	}
	throw new SyncStoreError("busy");
}
/** A change by the learner. It also works for a lesson that cannot sync. */
export const updateFamily = (id: string, update: (family: SyncFamily | null) => SyncFamily): SyncFamily => change(id, FOR_LEARNER, update);
/** A change by another device. It refuses a lesson that the rules cannot read completely. */
export const updateSyncedFamily = (id: string, update: (family: SyncFamily | null) => SyncFamily): SyncFamily => change(id, FOR_SYNC, update);

/**
 * Completes the writes that a stop of the app or an error interrupted. One bad
 * family stops no other one. A family with work in one of its records waits,
 * because a record can get another version. Gives the number of failures.
 */
export function recoverFamilies(isBusy: (recordId: string) => boolean = () => false): number {
	let failed = 0;
	for (const id of familyFileIds()) {
		const read = readHead(id);
		if (read.state !== "ok" || !read.head.pending || recordIdsOf(id).some(isBusy)) continue;
		try {
			change(id, FOR_REPAIR, (family) => family ?? newFamily(id));
		} catch (error) {
			failed++;
			console.error(`[sync] the last write of family ${id} is not complete. The app tries again later:`, error);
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
export function leaveTrash(id: string, leave: (family: SyncFamily) => LeftTrash): number {
	const readNow = () => {
		const read = load(id, FOR_LEARNER);
		if (read.state === "unreadable" || read.state === "newer") throw new SyncStoreError(read.state);
		return read;
	};
	let read = readNow();
	// A stopped write is complete before something leaves the Trash.
	if (read.state === "ok" && read.pending) {
		updateFamily(id, (family) => family ?? newFamily(id));
		read = readNow();
	}
	if (read.state !== "ok" || !read.head) return 0;
	if (read.pending) throw new SyncStoreError("busy");
	const { family, left } = leave(read.family);
	const erasing = left.map((version) => ({
		messageIds: version.messages.map((m) => m.id),
		jobsId: trashJobsId(id, trashKey(version)),
		...(version.carrier === undefined ? {} : { carrier: version.carrier }),
	}));
	// A different text goes away with the last version that has its message.
	const here = new Set([...family.versions, ...family.trash.map((entry) => entry.version)].flatMap((version) => version.messages.map((m) => m.id)));
	const { file } = planOf(read, { ...family, otherTexts: family.otherTexts.filter(({ message }) => here.has(message.id)) });
	if (familyStamp(id) !== read.stamps.family) throw new SyncStoreError("busy");
	writeFamilyFile({ ...file.head, ...(left.length > 0 ? { erasing: [...(read.head.erasing ?? []), ...erasing] } : {}) }, file.body);
	return left.length;
}
