/**
 * The merge of a lesson family (ADR 0005, sections 2, 3, 4 and 6). Pure
 * functions with no clock. Each device runs the same rules, so all devices
 * settle to the same lessons.
 */
import type { ChatDeleteMode } from "../graph-deletion.ts";
import type { LhMarkerMessage, LhMessage } from "../native-messages.ts";
import { asOwn, Intake, isOwn, markOf } from "./budget.ts";
import { deleteKey, isDeleted, isStrange, cutDeletes, markApplied, newDelete, markHeld, recordHas, strangeDeletes, trashKey, unionDeletes, wireDeletes, withNotice, withoutKeepsRest } from "./deletes.ts";
import { canonicalJson, hashOf, hashOfSet } from "./hash.ts";
import { copyId } from "./ids.ts";
import { admitted } from "./intake.ts";
import { BUDGETS, SYNC_LIMITS } from "./limits.ts";
import { asReceived, contentOf } from "./message.ts";
import { planOf } from "./plan.ts";
import type { Arrival, DeleteRecord, MergedVersion, Numbered, OtherText, SyncClock, SyncFamily, SyncVersion, TrashedVersion, WireFamily } from "./types.ts";
import { comparedOf, coreIdsOf, cutVersions, isCompaction, isStartOf, itemsToSend, unionInOrder, unionThreads, versionsToSend, wireName, type Compared } from "./version.ts";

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

/**
 * True for a time that is too far in the future here. One of the two clocks is
 * wrong. The refusal is not final: a merge gives `early`, and the sync tries again on another day.
 */
export const isEarly = ({ change }: Numbered<unknown>, now: number): boolean => change > now + SYNC_LIMITS.clockAheadMs;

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
	/** The kept versions of the learner. */
	ownEntries: ReadonlySet<Entry>;
	clock: SyncClock;
}

/** What belongs to a version but is not a message. */
type Items = Pick<SyncVersion, "turns" | "extractions" | "sideChats">;
type Keep = (key: string, messageId?: string) => boolean;

/** The union of these parts of all versions. A merge calculates it one time, also with many versions. */
function allItems(entries: readonly Entry[]): Items {
	const versions = entries.map((entry) => entry.version);
	const union = <T>(list: (v: SyncVersion) => readonly T[], keyOf: (item: T) => string) => versions.reduce<T[]>((all, v) => unionInOrder(all, list(v), keyOf), []);
	return {
		turns: union((v) => v.turns, (t) => t.id),
		extractions: union((v) => v.extractions, (e) => String(e.startedAt)),
		sideChats: [...unionThreads(versions).values()],
	};
}
/** Only the items that `keep` selects. */
const itemsOf = ({ turns, extractions, sideChats }: Items, keep: Keep): Items => ({
	turns: turns.filter((t) => keep(`turn ${t.id}`, t.messageId)),
	extractions: extractions.filter((e) => keep(`extraction ${e.startedAt}`)),
	sideChats: sideChats.filter((t) => keep(`side ${t.id}`, t.anchor.messageId)),
});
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
function liveItems(live: readonly Entry[], entries: readonly Entry[], all: Items): (entry: Entry) => Items {
	const lists = new Map(live.map((entry) => [entry, new Set(entry.ids)]));
	const continued = new Set(live.flatMap((entry) => partsOf(entry, entries).flatMap((part) => keysOf(part.version))));
	const everywhere = new Set(live.flatMap((entry) => entry.ids));
	return (entry) =>
		itemsOf(all, (key, messageId) => {
			if (messageId !== undefined && everywhere.has(messageId)) return lists.get(entry)!.has(messageId);
			return entry === live[0] && continued.has(key);
		});
}
/** A version in the Trash keeps all that it had. */
function trashedItems(entry: Entry, entries: readonly Entry[], all: Items): Items {
	const had = new Set(partsOf(entry, entries).flatMap((part) => keysOf(part.version)));
	return itemsOf(all, (key) => had.has(key));
}

/**
 * The kept versions that are versions of the learner. For each version of the
 * learner before, one kept version that continues it is always one too, whatever
 * another device sent or deleted.
 */
function ownAfter(before: readonly Entry[], kept: readonly Entry[]): Set<Entry> {
	const out = new Set(kept.filter((entry) => isOwn(entry.version)));
	for (const entry of before) {
		if (!isOwn(entry.version)) continue;
		const next = kept.filter((other) => isStartOf(entry, other));
		if (next.length > 0 && !next.some((other) => out.has(other))) out.add(next[0]!);
	}
	return out;
}

/** The learner never had these messages in this sequence in a version of the learner. */
const waits = (entry: Entry, own: readonly Entry[]): boolean => !own.some(({ core, version }) => core === entry.core && isOwn(version) && !(version as MergedVersion).waits);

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
		...(!known.ownEntries.has(entry) ? markOf(entry.version) : waits(entry, own) ? { waits: true as const } : {}),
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
	const deletes = markHeld(family.deletes, own);
	const dead = new Set(entries.filter((entry) => isDeleted(entry.ids.slice(0, entry.core), deletes)));
	const live = longest(entries.filter((entry) => !dead.has(entry))).sort((a, b) => compareAtFork(a, b, messages));
	// Each device puts only its own versions in its Trash.
	const kept = longest(entries.filter((entry) => dead.has(entry) && entry.at < own.length)).filter((entry) => !live.some((other) => isStartOf(entry, other)));
	const daysLeft = (entry: Entry) => family.trash[entry.at - family.versions.length]?.daysLeft ?? null;
	const all = allItems(entries);
	const known: Known = { entries, mine: own.length, messages, ownEntries: ownAfter(entries.slice(0, own.length), [...live, ...kept]), clock };
	const itemsFor = liveItems(live, entries, all);
	return {
		...family,
		deletes: live.length > 0 ? withoutKeepsRest(deletes) : deletes,
		versions: live.map((entry) => complete(entry, itemsFor(entry), known)),
		trash: kept.map((entry): TrashedVersion => ({ version: complete(entry, trashedItems(entry, entries, all), known), daysLeft: daysLeft(entry) })),
	};
}

// ─── The merge ───────────────────────────────────────────────────────────────

export interface MergeResult {
	/** It has no versions when the other device sent only delete records of an unknown lesson. Save it also then. */
	family: SyncFamily;
	/** The received messages that this device had already. The content hash does not cover them. */
	knownIds: string[];
	/** The versions that this merge moved to the Trash, and the ones there whose ideas it hides now. For the notice. */
	movedToTrash: SyncVersion[];
	/** The new parts that this device did not take, because the other device sent too many. The rest is complete. */
	full: number;
	/** This device refused a name or a folder because of its time. Give it to `settledHashes`. */
	early: boolean;
}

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
	const taken = admitted(family, own, received.versions, carrier);
	const versions = taken.versions.map(
		(v): SyncVersion => ({ ...v, messages: v.messages.map((m) => (own.has(m.id) ? m : asReceived(m))), name: receivedNumber(v.name, now), folder: receivedNumber(v.folder, now) }),
	);
	const intakes = [new Intake(() => family.deletes, BUDGETS.deletes, carrier)];
	// The merge reads the other families only for a lesson that this device never had.
	if (isStrange(family) && versions.length === 0) intakes.push(new Intake(() => strangeDeletes([...others()].filter((other) => other.id !== id).concat(family)), BUDGETS.strangeDeletes, carrier));
	const deletes = unionDeletes(family.deletes, received.deletes, carrier, [...family.versions, ...family.trash.map((entry) => entry.version)], intakes);
	const texts = new Intake(() => family.otherTexts, BUDGETS.otherTexts, carrier);
	intakes.push(texts);
	const settled = settle({ ...family, deletes, otherTexts: otherTextsOf(family, own, versions, texts, carrier) }, versions, clock);
	const marked = { ...settled, deletes: markApplied(settled.deletes, versions) };
	// The versions of the request were deleted already, so the lesson stays unknown and its limit applies.
	if (received.versions.length > 0 && isStrange(marked)) {
		const again = mergeFamily(id, mine, { versions: [], deletes: received.deletes }, arrival, others);
		return { ...again, family: { ...again.family, deletes: markApplied(again.family.deletes, versions) } };
	}
	const { family: next, moved } = withNotice(family, marked);
	return {
		family: next,
		knownIds: [...new Set(versions.flatMap((v) => v.messages.map((m) => m.id)))].filter((messageId) => own.has(messageId)),
		movedToTrash: moved,
		full: taken.full + intakes.reduce((sum, intake) => sum + intake.full, 0),
		early: received.versions.some((v) => isEarly(v.name, now) || isEarly(v.folder, now)),
	};
}

/** This device keeps its own text. It keeps one different text for each message and each other device. */
function otherTextsOf(family: SyncFamily, own: ReadonlyMap<string, LhMessage>, received: readonly SyncVersion[], intake: Intake, carrier: string): OtherText[] {
	const out = [...family.otherTexts];
	const hasOne = new Set(out.filter((other) => other.carrier === carrier).map((other) => other.message.id));
	const first = new Map(own);
	for (const { messages } of received)
		for (const message of messages) {
			const known = first.get(message.id);
			if (!known) first.set(message.id, message);
			else if (known !== message && !hasOne.has(message.id) && contentOf(known) !== contentOf(message)) {
				hasOne.add(message.id);
				const other: OtherText = { carrier, message };
				if (intake.take(other)) out.push(other);
			}
		}
	return out;
}

// ─── What the learner does ───────────────────────────────────────────────────

/** Sorts the versions again, for example after a new message in a copy. */
export const settleFamily = (family: SyncFamily, clock: SyncClock): SyncFamily => settle(family, [], clock);

/**
 * The learner continued a lesson on this device, for example with a new message.
 * `changes` has all messages of the version. The version is now a version of the
 * learner, also when another device made it. A new side chat message is not such a change.
 */
export function continueVersion(family: SyncFamily, version: SyncVersion, changes: Partial<SyncVersion> & Pick<SyncVersion, "messages">, clock: SyncClock): SyncFamily {
	if (!family.versions.includes(version)) throw new Error("This version is not in the family");
	const { waits: _waits, ...next } = asOwn<MergedVersion>({ ...version, ...changes });
	return settleFamily({ ...family, versions: family.versions.map((v) => (v === version ? next : v)) }, clock);
}

/** Moves a version to the Trash. The learner knows it, so its days start at once. `deleteId` is random. */
export function deleteVersion(family: SyncFamily, version: SyncVersion, mode: ChatDeleteMode, deleteId: string, clock: SyncClock): SyncFamily {
	const record: DeleteRecord = newDelete(deleteId, family.id, version.messages, mode);
	const next = settle({ ...family, deletes: [...family.deletes, record] }, [], clock);
	const key = trashKey(version);
	const isIt = (entry: TrashedVersion) => trashKey(entry.version) === key;
	return { ...next, trash: next.trash.map((entry) => (isIt(entry) ? { ...entry, daysLeft: SYNC_LIMITS.trashDays } : entry)) };
}

/**
 * Cancels each delete record that covers the version. The merge brings the
 * lesson back on all devices, so each cancelled record must travel.
 */
export function restoreVersion(family: SyncFamily, version: SyncVersion, clock: SyncClock): SyncFamily {
	const ids = coreIdsOf(version.messages);
	const deletes = family.deletes.map((record): DeleteRecord => (!record.cancelled && recordHas(record, ids) ? { ...record, cancelled: true, applied: true } : record));
	return settle({ ...family, deletes }, [], clock);
}

/** A version of the learner now, but the learner did not continue its messages. */
const asOwnWaiting = (version: SyncVersion): MergedVersion => ({ ...asOwn<SyncVersion>(version), ...(isOwn(version) ? {} : { waits: true as const }) });

/** A new name by the learner. */
export const renameVersion = (version: SyncVersion, name: string, { now, device }: SyncClock): SyncVersion => ({
	...asOwnWaiting(version),
	name: { value: name, change: nextChange(version.name.change, now), by: device },
});

/** The learner moves a lesson to a folder. Null is the top level. */
export const moveVersion = (version: SyncVersion, folderId: string | null, { now, device }: SyncClock): SyncVersion => ({
	...asOwnWaiting(version),
	folder: { value: folderId, change: nextChange(version.folder.change, now), by: device },
});

// ─── Ids and hashes ──────────────────────────────────────────────────────────

export interface VersionRecord {
	recordId: string;
	/** The family id. The first version does not have it. */
	conflictOf?: string;
	version: SyncVersion;
}

/** The record id of a version that comes after the versions with the message ids `earlier`. */
export function copyRecordId(family: string, { ids, core }: Compared, earlier: ReadonlySet<string>): string {
	const own = ids.slice(0, core).find((id) => !earlier.has(id));
	// A strange version can have only messages of earlier versions, in another order.
	return own === undefined ? copyId(family, "", ...ids) : copyId(family, own);
}

/**
 * The record ids of the versions. The first version has the family id. They are
 * for a new save only. A saved version is in the file that has its messages.
 */
export function recordsOf(family: Pick<SyncFamily, "id" | "versions">): VersionRecord[] {
	const earlier = new Set<string>();
	return family.versions.map((version, i) => {
		const compared = comparedOf(version.messages);
		const recordId = i === 0 ? family.id : copyRecordId(family.id, compared, earlier);
		for (const id of compared.ids) earlier.add(id);
		return i === 0 ? { recordId, version } : { recordId, conflictOf: family.id, version };
	});
}

/**
 * The hash of what travels. Two devices with the same hash have the same versions, delete records, side
 * chats, turns and extractions. The texts are not in it. The Trash and the
 * order on a device do not matter.
 */
export function familyHash(family: Pick<SyncFamily, "versions" | "deletes">): string {
	const versions = versionsToSend(family).map((v) => ({ messages: v.messages, ...itemsToSend(v) }));
	const each = (list: (v: (typeof versions)[number]) => string[]) => hashOfSet(versions.flatMap(list));
	return hashOf({
		versions: each((v) => [joined(comparedOf(v.messages))]),
		deletes: hashOfSet(wireDeletes(family).map((record) => `${deleteKey(record)} ${record.cancelled}`)),
		sideChats: each((v) => v.sideChats.flatMap((t) => [t.id, ...t.messages.map((m) => `${t.id} ${m.id}`)])),
		turns: each((v) => v.turns.map((t) => t.id)),
		extractions: each((v) => v.extractions.map((e) => String(e.startedAt))),
	});
}

/** What does not travel. When one number is not 0, or a merge gives `full`, two devices can stay different. */
export interface LeftOut {
	/** The lessons over the size of one lesson (error state 16). */
	tooLarge: number;
	/** The items over the limit of a list. */
	tooMany: number;
}
export function leftOut(family: Pick<SyncFamily, "versions" | "deletes">): LeftOut {
	const { items, cut, tooLarge } = cutVersions(family);
	return { tooLarge, tooMany: cut + cutDeletes(family).cut + items.reduce((sum, version) => sum + itemsToSend(version).cut, 0) };
}

/** The hash of the names and folders. They can stay different while a clock is wrong. */
export function nameHash(family: Pick<SyncFamily, "versions">): string {
	return hashOf(versionsToSend(family).map((v) => [joined(comparedOf(v.messages)), wireName(v.name), v.folder]).sort((a, b) => textOrder(a[0] as string, b[0] as string)));
}
