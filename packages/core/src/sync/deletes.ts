/**
 * Delete records and the Trash (ADR 0005, section 4). Pure functions.
 */
import type { ChatDeleteMode } from "../graph-deletion.ts";
import type { LhMessage } from "../native-messages.ts";
import { cutToBudget, isOwn, onWire, type Cut, type Intake } from "./budget.ts";
import { hashOf } from "./hash.ts";
import { BUDGETS, SYNC_LIMITS } from "./limits.ts";
import type { DeleteRecord, SyncFamily, SyncVersion, TrashedVersion, WireDelete } from "./types.ts";
import { coreIdsOf } from "./version.ts";

/** A merge compares each record with each version. Thus the set of a record is made only one time. */
const idSets = new WeakMap<readonly string[], ReadonlySet<string>>();
/** True when the record has each message of the version. It ignores `cancelled`. */
export function recordHas({ messageIds }: WireDelete, coreIds: readonly string[]): boolean {
	if (coreIds.length > messageIds.length) return false;
	let ids = idSets.get(messageIds);
	if (!ids) idSets.set(messageIds, (ids = new Set(messageIds)));
	return coreIds.every((id) => ids.has(id));
}

export const isDeleted = (coreIds: readonly string[], deletes: readonly DeleteRecord[]): boolean =>
	deletes.some((record) => !record.cancelled && recordHas(record, coreIds));

/** The record of a delete by the learner. `id` is random. */
export function newDelete(id: string, family: string, messages: readonly LhMessage[], mode: ChatDeleteMode): DeleteRecord {
	const messageIds = coreIdsOf(messages);
	return { id, family, messageIds, mode, cancelled: false, heldIds: messageIds };
}

/**
 * Two records are the same only when the id, the messages and the mode are the
 * same. Thus a false record with the id of a true one does not take its place.
 */
export const deleteKey = ({ id, messageIds, mode }: WireDelete): string => hashOf([id, mode, messageIds]);

/**
 * The union. In a known record, only `cancelled` can change, and only from false
 * to true. `intakes` has the limits. A new record that deletes a version with no
 * delete yet has more place. `known` has only the versions that this device had
 * before the request: a device cannot send a version to get place for its records.
 */
export function unionDeletes(mine: readonly DeleteRecord[], theirs: readonly WireDelete[], carrier: string, known: readonly SyncVersion[], intakes: readonly Intake[]): DeleteRecord[] {
	const out = new Map(mine.map((record) => [deleteKey(record), record]));
	const lists = known.map((version) => coreIdsOf(version.messages));
	const isNew = (record: WireDelete) => {
		const same = [...out.values()].filter((known) => known.mode === record.mode);
		return !record.cancelled && lists.some((ids) => recordHas(record, ids) && !isDeleted(ids, same));
	};
	for (const record of theirs) {
		const key = deleteKey(record);
		const same = out.get(key);
		if (!same) {
			if (intakes.every((intake) => intake.take(record, () => isNew(record)))) out.set(key, { ...record, heldIds: [], carrier });
		} else if (record.cancelled && !same.cancelled) out.set(key, { ...same, cancelled: true, ...(same.heldIds.length > 0 ? { applied: true } : {}) });
	}
	return [...out.values()];
}

/** Saves which messages of this device a record moves. The fact stays true after the Trash is empty. */
export function markHeld(deletes: readonly DeleteRecord[], versions: readonly SyncVersion[]): DeleteRecord[] {
	const lists = versions.map((version) => coreIdsOf(version.messages));
	return deletes.map((record) => {
		const held = new Set([...record.heldIds, ...lists.filter((ids) => recordHas(record, ids)).flat()]);
		return held.size === record.heldIds.length ? record : { ...record, heldIds: [...held] };
	});
}

/** The active records of a mode that moved a version of this device. */
export const heldRecords = (deletes: readonly DeleteRecord[], mode: ChatDeleteMode): DeleteRecord[] =>
	deletes.filter((record) => record.mode === mode && !record.cancelled && record.heldIds.length > 0);

/**
 * The one order of the choices about ideas. The lowest number wins: "keep" of
 * the learner on this device, "delete" of the learner here, "keep" of another
 * device, "delete" of another device. A wrong "keep" loses nothing, but a wrong
 * "delete" erases.
 */
const rankOf = (record: DeleteRecord): number => (isOwn(record) ? 0 : 2) + (record.mode === "preserve-graph" ? 0 : 1);
/** Lower than each choice. It does not keep, and it hides nothing. */
const NO_CHOICE = 5;
const isKeep = (rank: number): boolean => rank % 2 === 0;
const bothModes = (deletes: readonly DeleteRecord[]): DeleteRecord[] => [...heldRecords(deletes, "preserve-graph"), ...heldRecords(deletes, "delete-nodes")];

/** The messages whose ideas are hidden. The calculation runs at each read, so the order of arrival does not matter. */
export function hiddenIds(deletes: readonly DeleteRecord[]): Set<string> {
	const ranks = new Map<string, number>();
	for (const record of bothModes(deletes)) for (const id of record.heldIds) ranks.set(id, Math.min(ranks.get(id) ?? NO_CHOICE, rankOf(record)));
	return new Set([...ranks].filter(([, rank]) => !isKeep(rank)).map(([id]) => id));
}
/**
 * The same choice for the evidence with no message id. It counts all records of
 * the family together, and also a cancelled "keep" with `keepsRest`.
 */
export function keepsIdeas(deletes: readonly DeleteRecord[]): boolean {
	return isKeep([...bothModes(deletes), ...deletes.filter((record) => record.keepsRest)].reduce((best, record) => Math.min(best, rankOf(record)), NO_CHOICE));
}

/**
 * A request hides more ideas only with a notice. A version that is in the Trash
 * already needs a new notice, and its days start again. When no version of this
 * device has the messages any more, a notice can offer no "Restore". Then the
 * ideas of these messages stay visible. All other hidden ideas stay hidden.
 */
export function withNotice(before: SyncFamily, after: SyncFamily): { family: SyncFamily; moved: SyncVersion[] } {
	const old = hiddenIds(before.deletes);
	const more = new Set([...hiddenIds(after.deletes)].filter((id) => !old.has(id)));
	const isLessKept = keepsIdeas(before.deletes) && !keepsIdeas(after.deletes);
	const isWorse = ({ version }: TrashedVersion) => isLessKept || version.messages.some((m) => more.has(m.id));
	const trash = after.trash.map((entry) => (isWorse(entry) ? { ...entry, daysLeft: null } : entry));
	const known = new Set(before.trash.map((entry) => trashKey(entry.version)));
	const moved = trash.filter((entry) => entry.daysLeft === null && (isWorse(entry) || !known.has(trashKey(entry.version)))).map((entry) => entry.version);
	const here = new Set([...after.versions, ...trash.map((entry) => entry.version)].flatMap((version) => version.messages.map((m) => m.id)));
	const isLost = (id: string) => more.has(id) && !here.has(id);
	const wasKeep = new Set(isLessKept && here.size === 0 ? heldRecords(before.deletes, "preserve-graph").map(deleteKey) : []);
	const deletes = after.deletes.map((record): DeleteRecord => {
		if (record.mode === "preserve-graph") return wasKeep.has(deleteKey(record)) ? { ...record, keepsRest: true } : record;
		return record.heldIds.some(isLost) ? { ...record, heldIds: record.heldIds.filter((id) => !isLost(id)), applied: true } : record;
	});
	return { family: { ...after, trash, deletes }, moved };
}

/**
 * The lesson is on this device again, so the learner can choose again. A later
 * delete of this device hides all ideas. One of another device needs a notice.
 */
export const withoutKeepsRest = (deletes: readonly DeleteRecord[]): DeleteRecord[] =>
	deletes.map((record) => {
		if (!record.keepsRest) return record;
		const { keepsRest: _ended, ...rest } = record;
		return rest;
	});

/**
 * Marks the record that deletes a version on its arrival. Without it, a full
 * list could keep this record here, and the lesson stays alone on its device.
 */
export function markApplied(deletes: readonly DeleteRecord[], received: readonly SyncVersion[]): DeleteRecord[] {
	const out = [...deletes];
	const travels = (record: DeleteRecord) => isOwn(record) || record.applied || record.heldIds.length > 0;
	for (const { messages } of received) {
		const ids = coreIdsOf(messages);
		if (!isDeleted(ids, out) || isDeleted(ids, out.filter(travels))) continue;
		const at = out.findIndex((record) => !record.cancelled && recordHas(record, ids));
		out[at] = { ...out[at]!, applied: true };
	}
	return out;
}

/**
 * The records that travel. After the records of the learner come the ones that
 * had an effect on this device. A lesson with too many messages never travels,
 * so its record does not travel too.
 */
export function cutDeletes({ deletes }: Pick<SyncFamily, "deletes">): Cut<DeleteRecord> {
	const held = { "preserve-graph": new Set<string>(), "delete-nodes": new Set<string>() };
	const holds = new Set<DeleteRecord>(deletes.filter((record) => record.applied));
	for (const record of deletes) {
		const ids = held[record.mode];
		if (record.cancelled || record.heldIds.every((id) => ids.has(id))) continue;
		holds.add(record);
		for (const id of record.heldIds) ids.add(id);
	}
	const { items } = cutToBudget<DeleteRecord>(
		deletes.filter((record) => record.messageIds.length <= SYNC_LIMITS.messages),
		BUDGETS.deletes,
		(record) => holds.has(record),
	);
	return { items, cut: deletes.length - items.length };
}
/** The records as they travel. The hash of a family has the same ones. */
export const wireDeletes = (family: Pick<SyncFamily, "deletes">): WireDelete[] =>
	cutDeletes(family).items.map((record) => {
		const { heldIds: _held, applied: _applied, keepsRest: _keepsRest, ...wire } = onWire<DeleteRecord>(record);
		return wire;
	});

/** The lesson was never on this device: it has only delete records of other devices. */
export const isStrange = ({ versions, trash, deletes }: SyncFamily): boolean =>
	versions.length === 0 && trash.length === 0 && deletes.every((record) => !isOwn(record) && record.heldIds.length === 0);

/** The records of all lessons that this device never had. They have one limit together. */
export function* strangeDeletes(families: Iterable<SyncFamily>): Generator<DeleteRecord> {
	for (const family of families) if (isStrange(family)) yield* family.deletes;
}

// ─── The Trash ───────────────────────────────────────────────────────────────

/** The name of a version in the Trash, for a notice or a list. It changes when the version gets a new message. */
export const trashKey = (version: Pick<SyncVersion, "messages">): string => hashOf(coreIdsOf(version.messages));

const withTrash = (family: SyncFamily, trash: TrashedVersion[]): SyncFamily => ({ ...family, trash });

/**
 * The learner selected "OK" on the notice: the days of these versions start.
 * `shown` has the keys of the versions that the notice showed. A version that
 * arrived later needs its own notice.
 */
export function startTrashDays(family: SyncFamily, shown: ReadonlySet<string>): SyncFamily {
	return withTrash(family, family.trash.map((entry) => (entry.daysLeft === null && shown.has(trashKey(entry.version)) ? { ...entry, daysLeft: SYNC_LIMITS.trashDays } : entry)));
}

/**
 * True when `today` counts as a new day for the Trash ("YYYY-MM-DD", local).
 * A day that is not later than the last counted day does not count. Thus a
 * clock that jumps cannot empty the Trash.
 */
export const isNewTrashDay = (today: string, lastCounted: string | null): boolean => lastCounted === null || today > lastCounted;

/** A family after versions left its Trash. `eraseAfterTrash` needs it. */
export interface LeftTrash {
	family: SyncFamily;
	left: SyncVersion[];
}

/** One day of use. A version before the notice loses no day. `left` has the versions whose days ended. */
export function passTrashDay(family: SyncFamily): LeftTrash {
	const next = family.trash.map((entry) => (entry.daysLeft === null ? entry : { ...entry, daysLeft: entry.daysLeft - 1 }));
	const ended = (entry: TrashedVersion) => entry.daysLeft !== null && entry.daysLeft <= 0;
	return { family: withTrash(family, next.filter((entry) => !ended(entry))), left: next.filter(ended).map((entry) => entry.version) };
}

/** The learner empties the Trash. The records stay, so the lesson does not come back. */
export const emptyTrash = (family: SyncFamily): LeftTrash => ({ family: withTrash(family, []), left: family.trash.map((entry) => entry.version) });
