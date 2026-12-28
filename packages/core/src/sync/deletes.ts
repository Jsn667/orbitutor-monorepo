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
		const { heldIds: _held, applied: _applied, ...wire } = onWire<DeleteRecord>(record);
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
