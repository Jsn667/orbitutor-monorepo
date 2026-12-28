/**
 * The Trash of all families (ADR 0005, section 4): its list, its days, and the
 * ideas that leave the graph files after it.
 */
import type { SessionCheckpoint } from "@orbitutor/core/contracts";
import { emptyTrash, eraseAfterTrash, isNewTrashDay, isOwn, newFamily, passTrashDay, restoreVersion, startTrashDays, trashKey, type DeleteRecord, type GraphLines, type LeftTrash, type LineKind, type SyncFamily, type SyncVersion } from "@orbitutor/core/sync/index";
import { chatStamp, chatStore, readChat } from "./chats.ts";
import { graphStore, readGraphLines } from "./graph.ts";
import { jobStore } from "./jobs.ts";
import { messageIdsOf } from "./raw-lesson.ts";
import { countDay, daysLeftOf, hasOldDays, localDay, readDays, untilOfOld, type TrashDays } from "./sync-days.ts";
import { familyFileIds, familyStamp, readBody, readHead, removeFamilyFile, removeFamilyTemps, writeHead, type ErasedVersion, type FamilyHead, type TrashEntry } from "./sync-files.ts";
import { lessonIndex, recordIdsOf } from "./sync-load.ts";
import { leaveTrash, updateFamily } from "./sync-records.ts";

/** All families with a good family file. */
function* goodHeads(): Generator<FamilyHead> {
	for (const id of familyFileIds()) {
		const read = readHead(id);
		if (read.state === "ok") yield read.head;
	}
}
/** One bad family stops no other one. Gives the number of failures. */
function eachFamily(ids: Iterable<string>, work: (id: string) => void): number {
	let failed = 0;
	for (const id of [...ids]) {
		try {
			work(id);
		} catch (error) {
			failed++;
			console.error(`[sync] the Trash of family ${id} did not change:`, error);
		}
	}
	return failed;
}

/** A head as a family for the rules that need no message of the Trash. */
const familyOfHead = ({ id, deletes }: FamilyHead, versions: SyncVersion[] = []): SyncFamily => ({ id, versions, trash: [], deletes, otherTexts: [] });
/** The rules for the ideas read only the ids of the messages. */
const versionOf = (messages: readonly { id: string }[], mark: object = {}): SyncVersion => ({ messages, ...mark }) as unknown as SyncVersion;
type LessonIndex = ReturnType<typeof lessonIndex>;
const liveVersions = (family: string, index: LessonIndex): SyncVersion[] =>
	recordIdsOf(family, index).flatMap((id) => {
		const record = chatStore.getChat(id);
		return record ? [versionOf(messageIdsOf(record).map((message) => ({ id: message })))] : [];
	});

// ─── The view of the graph ───────────────────────────────────────────────────

const hidesIdeas = (record: DeleteRecord): boolean => record.mode === "delete-nodes" && !record.cancelled && record.heldIds.length > 0;

/** The families that can hide ideas, for `graphView`. A family that is not here hides nothing. */
export function hidingFamilies(): Map<string, SyncFamily> {
	const out = new Map<string, SyncFamily>();
	const index = lessonIndex();
	for (const head of goodHeads()) {
		if (!head.deletes.some(hidesIdeas)) continue;
		out.set(head.id, familyOfHead(head, liveVersions(head.id, index)));
	}
	return out;
}
/** Changes when a family can hide other ideas. A new message in a deleted lesson that is here again also changes it. */
export function hidingStamp(): string {
	const hiding = [...goodHeads()].filter((head) => head.deletes.some(hidesIdeas));
	if (hiding.length === 0) return "";
	const index = lessonIndex();
	return hiding.map(({ id }) => [id, familyStamp(id), ...recordIdsOf(id, index).flatMap((record) => [record, chatStamp(record)])].join(" ")).join("\n");
}

/** The families that this computer knows only from delete records. Their lessons can arrive later. */
export function strangeFamilies(): SyncFamily[] {
	const index = lessonIndex();
	return [...goodHeads()].filter((head) => head.trash.length === 0 && head.deletes.every((record) => !isOwn(record) && record.heldIds.length === 0) && recordIdsOf(head.id, index).length === 0).map((head) => familyOfHead(head));
}

/** False when the lesson or the session is deleted here. A lesson that this computer never had is not deleted. */
export const isDeletedHere = (id: string): boolean => readHead(id).state === "ok" && recordIdsOf(id).length === 0;

// ─── The list and the days ───────────────────────────────────────────────────

export interface TrashItem extends TrashEntry {
	family: string;
}
/** The Trash of this computer, without the messages. `daysLeft: null` needs a notice. */
export function listTrash(): TrashItem[] {
	const days = readDays();
	return [...goodHeads()].flatMap((head) => head.trash.map(({ until, daysLeft, ...entry }) => ({ ...entry, daysLeft: daysLeftOf({ ...entry, until, daysLeft }, days), family: head.id })));
}

/** The versions that a notice or a list showed: the keys of `listTrash`, by family. */
export type ShownTrash = ReadonlyMap<string, ReadonlySet<string>>;

/** The learner selected "OK" on the notice: the days of exactly these versions start. */
export const startDays = (shown: ShownTrash): number => eachFamily(shown.keys(), (id) => void updateFamily(id, (family) => startTrashDays(family ?? newFamily(id), shown.get(id)!)));

/**
 * Brings versions back from the Trash. The delete records stay, cancelled, so
 * the lesson also comes back on the other devices. Gives the number of failures.
 */
export const restoreFromTrash = (shown: ShownTrash): number =>
	eachFamily(shown.keys(), (id) => void updateFamily(id, (family) => {
		const keys = shown.get(id)!;
		const entries = (family?.trash ?? []).filter((entry) => keys.has(trashKey(entry.version)));
		return entries.reduce((next, entry) => restoreVersion(next, entry.version, { now: Date.now(), device: "computer" }), family ?? newFamily(id));
	}));

/** The versions whose days ended. The day counted already, so `passTrashDay` gets the state before it. */
const endedOf = (family: SyncFamily): LeftTrash => passTrashDay({ ...family, trash: family.trash.map((entry) => (entry.daysLeft === null ? entry : { ...entry, daysLeft: entry.daysLeft + 1 })) });

/** Gives the family files of the first form their day numbers. A stop between two files changes no days. */
function convertOldDays(today: string): number {
	const old = [...goodHeads()].filter(hasOldDays).map((head) => head.id);
	if (old.length === 0) return 0;
	const days = readDays();
	const failed = eachFamily(old, (id) => {
		const read = readHead(id);
		if (read.state !== "ok") return;
		const { countedOn: _countedOn, ...head } = read.head;
		writeHead({ ...head, trash: read.head.trash.map(({ daysLeft, ...entry }) => ({ ...entry, until: untilOfOld({ ...entry, daysLeft }, read.head, days, today) })) });
	});
	removeFamilyTemps();
	return failed;
}

/**
 * Counts one day of use, and erases the versions whose days ended. A day counts
 * one time, and a day before the last one does not count. Only the families with
 * such a version change.
 */
export function passDay(today = localDay()): number {
	let failed = convertOldDays(today);
	const hasEnd = (head: FamilyHead) => head.trash.some((entry) => entry.until !== null);
	// No version counts its days: the file with the days does not change.
	const days: TrashDays = [...goodHeads()].some(hasEnd) ? countDay(today) : readDays();
	const ended = [...goodHeads()].filter((head) => !hasOldDays(head) && head.trash.some((entry) => daysLeftOf(entry, days) === 0));
	failed += eachFamily(ended.map((head) => head.id), (id) => void leaveTrash(id, endedOf));
	return failed + finishErasing();
}

/** The learner empties the Trash, or erases some versions in it. The delete records stay. */
export function eraseFromTrash(shown?: ShownTrash): number {
	const ids = shown ? [...shown.keys()] : [...goodHeads()].filter((head) => head.trash.length > 0).map((head) => head.id);
	const failed = eachFamily(ids, (id) => void leaveTrash(id, shown ? (family) => takeOut(family, shown.get(id)!) : emptyTrash));
	return failed + finishErasing();
}
function takeOut(family: SyncFamily, keys: ReadonlySet<string>): LeftTrash {
	const isGone = (entry: SyncFamily["trash"][number]) => keys.has(trashKey(entry.version));
	return { family: { ...family, trash: family.trash.filter((entry) => !isGone(entry)) }, left: family.trash.filter(isGone).map((entry) => entry.version) };
}

// ─── The ideas after the Trash ───────────────────────────────────────────────

/**
 * Erases the ideas and the jobs of the versions that left the Trash. The heads
 * keep the list until the graph files are written. Thus a stop at each point
 * continues at the next start. Gives the number of failures.
 */
export function finishErasing(): number {
	const waiting = [...goodHeads()].filter((head) => head.erasing);
	if (waiting.length === 0) return 0;
	const index = lessonIndex();
	const parts = new Map<string, LeftTrash>();
	const unreadable = eachFamily(waiting.map((head) => head.id), (id) => void parts.set(id, leftOf(waiting.find((head) => head.id === id)!, index)));
	try {
		eraseIdeas([...parts.values()]);
	} catch (error) {
		console.error("[sync] the ideas of the erased lessons are still in the files. The app tries again later:", error);
		return unreadable + 1;
	}
	const failed = eachFamily(parts.keys(), (id) => {
		const read = readHead(id);
		if (read.state !== "ok") return;
		for (const { jobsId } of read.head.erasing ?? []) jobStore.deleteJobsForChat(jobsId);
		const { erasing: _done, ...head } = read.head;
		const isEmpty = head.trash.length === 0 && head.deletes.length === 0 && !head.pending && readBody(id, head)?.otherTexts.length === 0;
		if (isEmpty) removeFamilyFile(id);
		else writeHead(head);
	});
	removeFamilyTemps();
	return unreadable + failed;
}

/** Throws when a file of the family is damaged: "Restore" can need the ideas that are only in this file. */
function leftOf(head: FamilyHead, index: LessonIndex): LeftTrash {
	const body = head.trash.length > 0 ? readBody(head.id, head) : null;
	const isDamaged = (id: string) => !["ok", "missing"].includes(readChat(id).state);
	if ((head.trash.length > 0 && !body) || recordIdsOf(head.id, index).some(isDamaged)) throw new Error("A file of the lesson is damaged, so its ideas stay");
	const family = { ...familyOfHead(head, liveVersions(head.id, index)), trash: (body?.trash ?? []).map(({ version }) => ({ version, daysLeft: null })) };
	return { family, left: (head.erasing ?? []).map(({ messageIds, jobsId: _jobs, ...mark }: ErasedVersion) => versionOf(messageIds.map((id) => ({ id })), mark)) };
}

/** One rewrite of the graph files for all families together. */
function eraseIdeas(parts: readonly LeftTrash[]): void {
	if (parts.length === 0) return;
	const before = readGraphLines();
	const { lines } = eraseAfterTrash(before, parts, []);
	const changed = (Object.keys(before) as LineKind[]).filter((kind) => {
		const [a, b]: (readonly object[])[] = [before[kind], lines[kind]];
		return a!.length !== b!.length || a!.some((line, i) => line !== b![i]);
	});
	if (changed.length === 0) return;
	// The places first: after a stop between the two, the lines still show which places go away.
	removePlaces(before, lines);
	graphStore.rewriteLedgers(Object.fromEntries(changed.map((kind) => [kind, lines[kind]])) as { checkpoints?: SessionCheckpoint[] });
}

/** The places of the ideas and arguments that are not in the files any more. */
function removePlaces(before: GraphLines, after: GraphLines): void {
	const idsOf = ({ nodes, chains }: GraphLines) => new Set([...nodes, ...chains].map((line) => line.id));
	const [old, here] = [idsOf(before), idsOf(after)];
	const places = Object.entries(graphStore.readPositions());
	const kept = places.filter(([id]) => !old.has(id) || here.has(id));
	if (kept.length !== places.length) graphStore.writePositions(Object.fromEntries(kept));
}

// ─── A removed device ────────────────────────────────────────────────────────

const PART = 50;
/** Between two parts, the app answers other requests. */
const nextPart = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * The learner removed a device. Its delete records that moved no version of this
 * computer go away, so a lesson that they stopped can arrive. A record that
 * moved a version stays: the learner sees its lesson in the Trash. Such a record
 * covers no version here, so only the head of the family file changes. Gives the
 * number of failures.
 */
export async function forgetDevice(deviceId: string): Promise<number> {
	const isBlocker = (record: DeleteRecord) => record.carrier === deviceId && record.heldIds.length === 0;
	const ids = [...goodHeads()].filter((head) => head.deletes.some(isBlocker)).map((head) => head.id);
	let failed = 0;
	for (let at = 0; at < ids.length; at += PART) {
		failed += eachFamily(ids.slice(at, at + PART), (id) => {
			const read = readHead(id);
			if (read.state !== "ok") return;
			const head = { ...read.head, deletes: read.head.deletes.filter((record) => !isBlocker(record)) };
			// With no text, no Trash and no other record, the file has no use.
			if (head.size === 0 && head.deletes.length === 0 && !head.erasing) removeFamilyFile(id);
			else writeHead(head);
		});
		await nextPart();
	}
	removeFamilyTemps();
	return failed;
}
