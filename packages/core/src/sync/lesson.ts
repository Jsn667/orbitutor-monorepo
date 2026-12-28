/**
 * The merge of a lesson family (ADR 0005, sections 2, 3, 4 and 6). Pure
 * functions with no clock. Each device runs the same rules, so all devices
 * settle to the same lessons.
 */
import type { ChatDeleteMode } from "../graph-deletion.ts";
import type { LhMarkerMessage, LhMessage } from "../native-messages.ts";
import { deleteKey, hasTooManyStrange, isDeleted, isStrange, markHeld, newDelete, recordHas, trashKey, unionDeletes, wireDeletes } from "./deletes.ts";
import { canonicalJson, hashOf, hashOfSet } from "./hash.ts";
import { copyId } from "./ids.ts";
import { SYNC_LIMITS } from "./limits.ts";
import { asReceived, contentOf } from "./message.ts";
import { planOf } from "./plan.ts";
import {
	SyncRefusal,
	type Arrival,
	type DeleteRecord,
	type Numbered,
	type OtherText,
	type SyncClock,
	type SyncFamily,
	type SyncVersion,
	type TrashedVersion,
	type WireFamily,
} from "./types.ts";
import { comparedOf, coreIdsOf, isCompaction, isStartOf, unionInOrder, unionThreads, wireName, type Compared } from "./version.ts";

export const newFamily = (id: string, versions: SyncVersion[] = []): SyncFamily => ({ id, versions, trash: [], deletes: [], otherTexts: [] });

// ─── Change numbers (section 6) ──────────────────────────────────────────────

const isGoodNumber = (change: unknown, now: number): change is number =>
	Number.isSafeInteger(change) && (change as number) >= 0 && (change as number) <= now + SYNC_LIMITS.clockAheadMs;

/** The number for a change by the learner: the time, or the last number plus 1 when that is higher. */
export const nextChange = (last: number, now: number): number => (isGoodNumber(last, now) ? Math.max(last + 1, now) : now);

/** Which of two values is newer: the number, then a computer, then the later text. Below 0: `a` is older. */
export function compareNumbered<T>(a: Numbered<T>, b: Numbered<T>): number {
	if (a.change !== b.change) return a.change - b.change;
	if (a.by !== b.by) return a.by === "computer" ? 1 : -1;
	const [x, y] = [canonicalJson(a.value), canonicalJson(b.value)];
	return x === y ? 0 : x > y ? 1 : -1;
}
const newest = <T>(values: readonly Numbered<T>[]): Numbered<T> => values.reduce((best, value) => (compareNumbered(value, best) > 0 ? value : best));

/** A received number that is wrong counts as 0. Thus each other name wins. */
export const receivedNumber = <T>(value: Numbered<T>, now: number): Numbered<T> => (isGoodNumber(value.change, now) ? value : { ...value, change: 0 });

/** This device had a wrong clock: its own wrong number gets the current time. */
export const correctNumber = <T>(value: Numbered<T>, now: number): Numbered<T> => (isGoodNumber(value.change, now) ? value : { ...value, change: now });

/** The same for the names and folders of a lesson. Call it before each sync. */
export function correctNumbers(family: SyncFamily, now: number): SyncFamily {
	const version = (v: SyncVersion): SyncVersion => {
		const [name, folder] = [correctNumber(v.name, now), correctNumber(v.folder, now)];
		return name === v.name && folder === v.folder ? v : { ...v, name, folder };
	};
	return { ...family, versions: family.versions.map(version), trash: family.trash.map((entry) => ({ ...entry, version: version(entry.version) })) };
}

// ─── The split into lessons and Trash (sections 2 to 4) ──────────────────────

interface Entry extends Compared {
	version: SyncVersion;
	/** The place in the list of all versions. The own versions come first. */
	at: number;
}

const joined = (entry: Compared): string => entry.ids.join(" ");
const textOrder = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);

/** Without the versions that are a start of another version. */
function longest(entries: readonly Entry[]): Entry[] {
	const sorted = [...entries].sort((a, b) => b.core - a.core || b.ids.length - a.ids.length || textOrder(joined(a), joined(b)) || a.at - b.at);
	const kept: Entry[] = [];
	for (const entry of sorted) if (!kept.some((other) => isStartOf(entry, other))) kept.push(entry);
	return kept;
}

/** The order at a fork: a message from a computer, then the earlier one, then the smaller id. */
function compareAtFork(a: Entry, b: Entry, messages: ReadonlyMap<string, LhMessage>): number {
	const end = Math.min(a.core, b.core);
	let i = 0;
	while (i < end && a.ids[i] === b.ids[i]) i++;
	const [x, y] = [messages.get(a.ids[i] ?? ""), messages.get(b.ids[i] ?? "")];
	if (!x || !y) return a.core - b.core;
	const phone = (m: LhMessage) => (m.madeOn === "phone" ? 1 : 0);
	return phone(x) - phone(y) || (x.timestamp ?? 0) - (y.timestamp ?? 0) || textOrder(x.id, y.id);
}

/**
 * The summaries of this device, at their place. A summary stays when all
 * messages before it are in the version.
 */
function withCompactions(whole: Compared, messages: LhMessage[], own: readonly Entry[]): LhMessage[] {
	const markers = new Map<string, { marker: LhMarkerMessage; place: number }>();
	for (const { version } of own)
		for (const [i, marker] of version.messages.entries()) {
			if (!isCompaction(marker) || markers.has(marker.id)) continue;
			const before = comparedOf(version.messages.slice(0, i));
			const all = before.ids.length;
			if (isStartOf({ ids: before.ids, core: all }, whole)) markers.set(marker.id, { marker, place: all });
			else if (isStartOf(before, whole)) markers.set(marker.id, { marker, place: before.core });
		}
	if (markers.size === 0) return messages;
	const at = new Map<number, LhMessage[]>();
	for (const { marker, place } of markers.values()) at.set(place, [...(at.get(place) ?? []), marker]);
	return [...(at.get(0) ?? []), ...messages.flatMap((m, i) => [m, ...(at.get(i + 1) ?? [])])];
}

interface Known {
	entries: readonly Entry[];
	/** How many of the entries this device had before. */
	mine: number;
	messages: ReadonlyMap<string, LhMessage>;
	clock: SyncClock;
}

/** What belongs to a version but is not a message. */
type Items = Pick<SyncVersion, "turns" | "extractions" | "sideChats">;
type Keep = (key: string, messageId?: string) => boolean;

/** The union of these parts, with only the ones that `keep` selects. */
function itemsOf(entries: readonly Entry[], keep: Keep): Items {
	const versions = entries.map((entry) => entry.version);
	const union = <T>(list: (v: SyncVersion) => readonly T[], keyOf: (item: T) => string) => versions.reduce<T[]>((all, v) => unionInOrder(all, list(v), keyOf), []);
	return {
		turns: union((v) => v.turns, (t) => t.id).filter((t) => keep(`turn ${t.id}`, t.messageId)),
		extractions: union((v) => v.extractions, (e) => String(e.startedAt)).filter((e) => keep(`extraction ${e.startedAt}`)),
		sideChats: [...unionThreads(versions).values()].filter((t) => keep(`side ${t.id}`, t.anchor.messageId)),
	};
}
const keysOf = ({ turns, extractions, sideChats }: Items): string[] => [
	...turns.map((t) => `turn ${t.id}`),
	...extractions.map((e) => `extraction ${e.startedAt}`),
	...sideChats.map((t) => `side ${t.id}`),
];
/** The entries that the kept version continues, with the kept one. */
const partsOf = (entry: Entry, entries: readonly Entry[]): Entry[] => entries.filter((other) => isStartOf(other, entry));

/**
 * A side chat or a usage line goes to each lesson that has its message. When no
 * lesson has the message, or the line has none, it goes to the first lesson.
 * Thus devices with the same family hash have each one at the same place.
 */
function liveItems(live: readonly Entry[], entries: readonly Entry[]): (entry: Entry) => Items {
	const lists = new Map(live.map((entry) => [entry, new Set(entry.ids)]));
	const continued = new Set(live.flatMap((entry) => partsOf(entry, entries).flatMap((part) => keysOf(part.version))));
	return (entry) =>
		itemsOf(entries, (key, messageId) => {
			if (messageId !== undefined && [...lists.values()].some((ids) => ids.has(messageId))) return lists.get(entry)!.has(messageId);
			return entry === live[0] && continued.has(key);
		});
}
/** A version in the Trash keeps all that it had. */
function trashedItems(entry: Entry, entries: readonly Entry[]): Items {
	const had = new Set(partsOf(entry, entries).flatMap((part) => keysOf(part.version)));
	return itemsOf(entries, (key) => had.has(key));
}

/** A kept version with the newest name and all other parts of the versions that it continues. */
function complete(entry: Entry, items: Items, known: Known): SyncVersion {
	const { entries, mine, clock } = known;
	const parts = partsOf(entry, entries);
	const own = parts.filter((part) => part.at < mine);
	const base = (own[0] ?? entries[0]!).version;
	const updated = parts
		.map((part) => (part.at < mine ? Date.parse(part.version.updatedAt) : Math.min(Date.parse(part.version.updatedAt), clock.now)))
		.filter(Number.isFinite);
	const snapshots = Object.assign({}, ...entries.map((e) => e.version.imageSnapshots ?? {}).reverse()) as NonNullable<SyncVersion["imageSnapshots"]>;
	const tree = treeOf(entry, own, known);
	const { kind, practiceSource } = base;
	const { carrier } = (own[0] ?? entry).version;
	return {
		messages: withCompactions(entry, entry.ids.map((id) => known.messages.get(id)!), entries.slice(0, mine)),
		name: newest(parts.map((part) => part.version.name)),
		folder: newest(parts.map((part) => part.version.folder)),
		createdAt: base.createdAt,
		updatedAt: updated.length > 0 ? new Date(Math.max(...updated)).toISOString() : base.updatedAt,
		...(kind ? { kind } : {}),
		...(practiceSource ? { practiceSource } : {}),
		...(tree ? { tree } : {}),
		...(Object.keys(snapshots).length > 0 ? { imageSnapshots: snapshots } : {}),
		...(carrier === undefined ? {} : { carrier }),
		...items,
	};
}

/** The plan comes from the messages. With no good result, this device keeps its plan. */
function treeOf(entry: Entry, own: readonly Entry[], { messages, clock }: Known): SyncVersion["tree"] {
	const mine = own.find((part) => part.version.tree)?.version.tree;
	const made = planOf(entry.ids.map((id) => messages.get(id)!));
	if (made) return made;
	return mine ?? (clock.device === "phone" ? entry.version.tree : undefined);
}

/**
 * Splits all known versions into the lessons and the Trash. The result depends
 * only on the input. Thus a crash or a repeated request gives the same result.
 */
function settle(family: SyncFamily, received: readonly SyncVersion[], clock: SyncClock): SyncFamily {
	const own = [...family.versions, ...family.trash.map((entry) => entry.version)];
	// One message id has one content in a family: the content that this device had first.
	const messages = new Map<string, LhMessage>();
	for (const version of [...own, ...received]) for (const m of version.messages) if (!messages.has(m.id)) messages.set(m.id, m);
	// This comes before the comparison: a false text cannot make a message of a failed reply.
	const entries = [...own, ...received].map((version, at): Entry => ({ version, at, ...comparedOf(version.messages.map((m) => messages.get(m.id)!)) }));
	const known: Known = { entries, mine: own.length, messages, clock };

	const deletes = markHeld(family.deletes, own);
	const dead = new Set(entries.filter((entry) => isDeleted(entry.ids.slice(0, entry.core), deletes)));
	const live = longest(entries.filter((entry) => !dead.has(entry))).sort((a, b) => compareAtFork(a, b, messages));
	// Each device puts only its own versions in its Trash.
	const kept = longest(entries.filter((entry) => dead.has(entry) && entry.at < own.length)).filter((entry) => !live.some((other) => isStartOf(entry, other)));
	const daysLeft = (entry: Entry) => family.trash[entry.at - family.versions.length]?.daysLeft ?? null;
	const itemsFor = liveItems(live, entries);
	return {
		...family,
		deletes,
		versions: live.map((entry) => complete(entry, itemsFor(entry), known)),
		trash: kept.map((entry): TrashedVersion => ({ version: complete(entry, trashedItems(entry, entries), known), daysLeft: daysLeft(entry) })),
	};
}

// ─── The merge ───────────────────────────────────────────────────────────────

export interface MergeResult {
	/** It has no versions when the other device sent only delete records of an unknown lesson. Save it also then. */
	family: SyncFamily;
	/** The received messages that this device had already. The content hash does not cover them. */
	knownIds: string[];
	/** The versions that this merge moved to the Trash, for the notice. */
	movedToTrash: SyncVersion[];
}

/** The versions that this device has from one other device, also in the Trash. */
const countOf = ({ versions, trash }: SyncFamily, carrier: string): number => [...versions, ...trash.map((entry) => entry.version)].filter((version) => version.carrier === carrier).length;

/**
 * Merges what the other device sent. `received` comes from the parser. A sync
 * erases nothing: each own message stays in a lesson or in the Trash. `others`
 * gives the other families of this device. The merge reads them only for the
 * delete records of a lesson that this device never had.
 */
export function mergeFamily(id: string, mine: SyncFamily | null, received: WireFamily, arrival: Arrival, others: () => Iterable<SyncFamily>): MergeResult {
	const { from, carrier, now } = arrival;
	const clock: SyncClock = { now, device: from === "phone" ? "computer" : "phone" };
	const family = correctNumbers(mine ?? newFamily(id), now);
	const own = new Map<string, LhMessage>();
	for (const v of [...family.versions, ...family.trash.map((entry) => entry.version)]) for (const m of v.messages) if (!own.has(m.id)) own.set(m.id, m);
	const versions = received.versions.map(
		(v): SyncVersion => ({ ...v, carrier, messages: v.messages.map((m) => (own.has(m.id) ? m : asReceived(m))), name: receivedNumber(v.name, now), folder: receivedNumber(v.folder, now) }),
	);
	const deletes = unionDeletes(family.deletes, received.deletes, arrival, [...family.versions, ...versions]);
	const next = settle({ ...family, deletes, otherTexts: otherTextsOf(family, own, versions, carrier) }, versions, clock);
	if (countOf(next, carrier) > Math.max(SYNC_LIMITS.versions[from], countOf(family, carrier))) throw new SyncRefusal("too-many");
	if (isStrange(next) && hasTooManyStrange(next, others(), carrier)) throw new SyncRefusal("too-many");
	const before = new Set(family.trash.map((entry) => trashKey(entry.version)));
	return {
		family: next,
		knownIds: [...new Set(versions.flatMap((v) => v.messages.map((m) => m.id)))].filter((messageId) => own.has(messageId)),
		movedToTrash: next.trash.filter((entry) => entry.daysLeft === null && !before.has(trashKey(entry.version))).map((entry) => entry.version),
	};
}

/** This device keeps its own text. It keeps one different text for each message and each other device. */
function otherTextsOf(family: SyncFamily, own: ReadonlyMap<string, LhMessage>, received: readonly SyncVersion[], carrier: string): OtherText[] {
	const out = [...family.otherTexts];
	const hasOne = new Set(out.filter((other) => other.carrier === carrier).map((other) => other.message.id));
	const first = new Map(own);
	for (const { messages } of received)
		for (const message of messages) {
			const known = first.get(message.id);
			if (!known) first.set(message.id, message);
			else if (known !== message && !hasOne.has(message.id) && contentOf(known) !== contentOf(message)) {
				hasOne.add(message.id);
				out.push({ carrier, message });
			}
		}
	return out;
}

// ─── What the learner does ───────────────────────────────────────────────────

/** Sorts the versions again, for example after a new message in a copy. */
export const settleFamily = (family: SyncFamily, clock: SyncClock): SyncFamily => settle(family, [], clock);

/** Moves a version to the Trash. The learner knows it, so its days start at once. `deleteId` is random. */
export function deleteVersion(family: SyncFamily, version: SyncVersion, mode: ChatDeleteMode, deleteId: string, clock: SyncClock): SyncFamily {
	const record: DeleteRecord = newDelete(deleteId, family.id, version.messages, mode);
	const next = settle({ ...family, deletes: [...family.deletes, record] }, [], clock);
	const key = trashKey(version);
	const isIt = (entry: TrashedVersion) => trashKey(entry.version) === key;
	return { ...next, trash: next.trash.map((entry) => (isIt(entry) ? { ...entry, daysLeft: SYNC_LIMITS.trashDays } : entry)) };
}

/** Cancels each delete record that covers the version. The merge brings the lesson back on all devices. */
export function restoreVersion(family: SyncFamily, version: SyncVersion, clock: SyncClock): SyncFamily {
	const ids = coreIdsOf(version.messages);
	return settle({ ...family, deletes: family.deletes.map((record) => (recordHas(record, ids) ? { ...record, cancelled: true } : record)) }, [], clock);
}

/** A new name by the learner. */
export const renameVersion = (version: SyncVersion, name: string, { now, device }: SyncClock): SyncVersion => ({
	...version,
	name: { value: name, change: nextChange(version.name.change, now), by: device },
});

/** The learner moves a lesson to a folder. Null is the top level. */
export const moveVersion = (version: SyncVersion, folderId: string | null, { now, device }: SyncClock): SyncVersion => ({
	...version,
	folder: { value: folderId, change: nextChange(version.folder.change, now), by: device },
});

// ─── Ids and hashes ──────────────────────────────────────────────────────────

export interface VersionRecord {
	recordId: string;
	/** The family id. The first version does not have it. */
	conflictOf?: string;
	version: SyncVersion;
}

/** The record ids of the versions. The first version has the family id. */
export function recordsOf(family: Pick<SyncFamily, "id" | "versions">): VersionRecord[] {
	const earlier = new Set<string>();
	return family.versions.map((version, i) => {
		const { ids, core } = comparedOf(version.messages);
		const own = ids.slice(0, core).find((id) => !earlier.has(id));
		for (const id of ids) earlier.add(id);
		if (i === 0) return { recordId: family.id, version };
		// A strange version can have only messages of earlier versions, in another order.
		return { recordId: own === undefined ? copyId(family.id, "", ...ids) : copyId(family.id, own), conflictOf: family.id, version };
	});
}

/**
 * Two devices with the same hash have the same versions, delete records, side
 * chats, turns and extractions. The texts are not in it. The Trash and the
 * order on a device do not matter.
 */
export function familyHash(family: Pick<SyncFamily, "versions" | "deletes">): string {
	const { versions } = family;
	const each = (list: (v: SyncVersion) => string[]) => hashOfSet(versions.flatMap(list));
	return hashOf({
		versions: each((v) => [joined(comparedOf(v.messages))]),
		deletes: hashOfSet(wireDeletes(family).map((record) => `${deleteKey(record)} ${record.cancelled}`)),
		sideChats: each((v) => v.sideChats.flatMap((t) => [t.id, ...t.messages.map((m) => `${t.id} ${m.id}`)])),
		turns: each((v) => v.turns.map((t) => t.id)),
		extractions: each((v) => v.extractions.map((e) => String(e.startedAt))),
	});
}

/** The hash of the names and folders. They can stay different while a clock is wrong. */
export function nameHash(family: Pick<SyncFamily, "versions">): string {
	return hashOf(family.versions.map((v) => [joined(comparedOf(v.messages)), wireName(v.name), v.folder]).sort((a, b) => textOrder(a[0] as string, b[0] as string)));
}
