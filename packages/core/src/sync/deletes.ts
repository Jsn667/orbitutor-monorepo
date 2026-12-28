/**
 * Delete records and the Trash (ADR 0005, section 4). Pure functions.
 */
import type { ChatDeleteMode } from "../graph-deletion.ts";
import type { LhMessage } from "../native-messages.ts";
import { SYNC_LIMITS } from "./limits.ts";
import type { DeleteRecord, SyncFamily, SyncVersion, TrashedVersion, WireDelete } from "./types.ts";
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
	return { id, family, messageIds: coreIdsOf(messages), mode, cancelled: false, held: true };
}

/**
 * The union by id. In a known record, only `cancelled` can change, and only
 * from false to true. The device ignores each other difference.
 */
export function unionDeletes(mine: readonly DeleteRecord[], theirs: readonly WireDelete[]): DeleteRecord[] {
	const out = new Map(mine.map((record) => [record.id, record]));
	for (const record of theirs) {
		const known = out.get(record.id);
		if (!known) out.set(record.id, { ...record, held: false });
		else if (record.cancelled && !known.cancelled) out.set(record.id, { ...known, cancelled: true });
	}
	return [...out.values()];
}

/** Saves which records cover a version that this device has. The fact stays true after the Trash is empty. */
export function markHeld(deletes: readonly DeleteRecord[], versions: readonly SyncVersion[]): DeleteRecord[] {
	const lists = versions.map((version) => coreIdsOf(version.messages));
	return deletes.map((record) => (record.held || !lists.some((ids) => recordHas(record, ids)) ? record : { ...record, held: true }));
}

/** What travels of a record. */
export const wireDelete = ({ held: _held, ...record }: DeleteRecord): WireDelete => record;

// ─── The Trash ───────────────────────────────────────────────────────────────

const withTrash = (family: SyncFamily, trash: TrashedVersion[]): SyncFamily => ({ ...family, trash });

/** The learner selected "OK" on the notice: the days of these lessons start. */
export function startTrashDays(family: SyncFamily): SyncFamily {
	return withTrash(family, family.trash.map((entry) => ({ ...entry, daysLeft: entry.daysLeft ?? SYNC_LIMITS.trashDays })));
}

/**
 * True when `today` counts as a new day for the Trash ("YYYY-MM-DD", local).
 * A day that is not later than the last counted day does not count. Thus a
 * clock that jumps cannot empty the Trash.
 */
export const isNewTrashDay = (today: string, lastCounted: string | null): boolean => lastCounted === null || today > lastCounted;

/** One day of use. A version before the notice loses no day. `left` has the versions whose days ended. */
export function passTrashDay(family: SyncFamily): { family: SyncFamily; left: SyncVersion[] } {
	const next = family.trash.map((entry) => (entry.daysLeft === null ? entry : { ...entry, daysLeft: entry.daysLeft - 1 }));
	const ended = (entry: TrashedVersion) => entry.daysLeft !== null && entry.daysLeft <= 0;
	return { family: withTrash(family, next.filter((entry) => !ended(entry))), left: next.filter(ended).map((entry) => entry.version) };
}

/** The learner empties the Trash. The records stay, so the lesson does not come back. */
export const emptyTrash = (family: SyncFamily): SyncFamily => withTrash(family, []);
