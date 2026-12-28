/**
 * Delete records and the Trash (ADR 0005, section 4). Pure functions.
 */
import type { ChatDeleteMode } from "../graph-deletion.ts";
import type { LhMessage } from "../native-messages.ts";
import { hashOf } from "./hash.ts";
import { SYNC_LIMITS } from "./limits.ts";
import type { Arrival, DeleteRecord, DeviceKind, SyncFamily, SyncVersion, TrashedVersion, WireDelete } from "./types.ts";
import { coreIdsOf } from "./version.ts";

/** True when the record has each message of the version. It ignores `cancelled`. */
export function recordHas(record: WireDelete, coreIds: readonly string[]): boolean {
	const ids = new Set(record.messageIds);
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

/** The first records that are in the limits of a family, from one device. */
function inLimits<T extends WireDelete>(records: readonly T[], from: DeviceKind): T[] {
	let ids = 0;
	return records.slice(0, SYNC_LIMITS.deletes[from]).filter((record) => (ids += record.messageIds.length) <= SYNC_LIMITS.deleteIds[from]);
}

/**
 * The union. In a known record, only `cancelled` can change, and only from false
 * to true. The limits count the records of one carrier. Over them, its records
 * that cover nothing go away first. The records of the learner always stay.
 */
export function unionDeletes(mine: readonly DeleteRecord[], theirs: readonly WireDelete[], { carrier, from }: Pick<Arrival, "carrier" | "from">, versions: readonly SyncVersion[]): DeleteRecord[] {
	const out = new Map(mine.map((record) => [deleteKey(record), record]));
	for (const record of theirs) {
		const key = deleteKey(record);
		const known = out.get(key);
		if (!known) out.set(key, { ...record, heldIds: [], carrier });
		else if (record.cancelled && !known.cancelled) out.set(key, { ...known, cancelled: true });
	}
	const all = [...out.values()];
	const sent = all.filter((record) => record.carrier === carrier);
	if (inLimits(sent, from).length === sent.length) return all;
	const lists = versions.map((version) => coreIdsOf(version.messages));
	const rank = (record: DeleteRecord) => (record.heldIds.length > 0 ? 0 : lists.some((ids) => recordHas(record, ids)) ? 1 : 2);
	const kept = new Set(inLimits([0, 1, 2].flatMap((n) => sent.filter((record) => rank(record) === n)), from));
	return all.filter((record) => record.carrier !== carrier || kept.has(record));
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
 * The records that travel. The hash of a family has the same ones. The receiver
 * refuses a longer list. Then the records of the learner travel first.
 */
export function wireDeletes({ deletes }: Pick<SyncFamily, "deletes">): WireDelete[] {
	const rank = (record: DeleteRecord) => (record.carrier === undefined ? 0 : record.heldIds.length > 0 ? 1 : 2);
	const sorted = [0, 1, 2].flatMap((n) => deletes.filter((record) => rank(record) === n));
	return inLimits(sorted, "computer").map(({ heldIds: _held, carrier: _carrier, ...record }) => record);
}

/** The lesson was never on this device: it has only delete records of other devices. */
export const isStrange = ({ versions, trash, deletes }: SyncFamily): boolean =>
	versions.length === 0 && trash.length === 0 && deletes.every((record) => record.carrier !== undefined && record.heldIds.length === 0);

/** True when one device sent too many records for lessons that this device never had. `known` has the other such families. */
export function hasTooManyStrange(family: SyncFamily, known: Iterable<SyncFamily>, carrier: string): boolean {
	let [records, ids] = [0, 0];
	const count = ({ deletes }: SyncFamily) => {
		for (const record of deletes) if (record.carrier === carrier) [records, ids] = [records + 1, ids + record.messageIds.length];
	};
	count(family);
	for (const other of known) if (other.id !== family.id && isStrange(other)) count(other);
	return records > SYNC_LIMITS.strangeDeletes || ids > SYNC_LIMITS.strangeDeleteIds;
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
