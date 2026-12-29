/**
 * The comparison of two versions of a lesson, and the parts of a version
 * (ADR 0005, section 2). The comparison uses the message ids, never the texts.
 */
import type { ChatRecord, ImageSnapshot, SideChatMessage } from "../contracts/chat.ts";
import { userFacingTextOf, type LhMarkerMessage, type LhMessage } from "../native-messages.ts";
import { cleanStoredErrors } from "../saved-errors.ts";
import { syncName } from "../lesson-name.ts";
import { cutToBudget, fits, isOwn, markOf, onWire, type Cut, type Mark, type Marked } from "./budget.ts";
import { copyJson, hashOf } from "./hash.ts";
import type { ImageBytes } from "./images.ts";
import { BUDGETS } from "./limits.ts";
import { contentOf, isLessonSize, wireMessage } from "./message.ts";
import type { DeviceKind, MergedVersion, Numbered, SyncFamily, SyncSideChat, SyncVersion } from "./types.ts";

export const isCompaction = (m: LhMessage): m is LhMarkerMessage => m.role === "custom" && m.customType === "compaction";

/** An entry that a device adds without the learner. At the end of a list it makes no conflict. */
export function isMachineEntry(m: LhMessage): boolean {
	if (m.role === "custom") return m.customType === "probe-handoff" || m.customType === "plan-block" || m.customType === "problem-dismissed";
	return m.role === "assistant" && (m.stopReason === "error" || m.stopReason === "aborted") && userFacingTextOf(m.content).length === 0;
}

/** The parts of a version that the rules compare. */
export interface Compared {
	/** All message ids, without the compaction markers. */
	ids: string[];
	/** The number of ids before the machine entries at the end. */
	core: number;
}

export function comparedOf(messages: readonly LhMessage[]): Compared {
	const list = messages.filter((m) => !isCompaction(m));
	let core = list.length;
	while (core > 0 && isMachineEntry(list[core - 1]!)) core--;
	return { ids: list.map((m) => m.id), core };
}

/** The message ids that a delete record saves. */
export const coreIdsOf = (messages: readonly LhMessage[]): string[] => {
	const { ids, core } = comparedOf(messages);
	return ids.slice(0, core);
};

/** True when `b` has all messages of `a` at its start. */
export function isStartOf(a: Compared, b: Compared): boolean {
	if (a.core > b.ids.length) return false;
	for (let i = 0; i < a.core; i++) if (a.ids[i] !== b.ids[i]) return false;
	return true;
}

/**
 * Puts the new items of `more` into `list`, each one after the item that it
 * follows in `more`. Thus an answer stays after its question.
 */
export function unionInOrder<T>(list: readonly T[], more: readonly T[], keyOf: (item: T) => string): T[] {
	const known = new Set(list.map(keyOf));
	const after = new Map<string | null, T[]>();
	let last: string | null = null;
	for (const item of more) {
		const key = keyOf(item);
		if (known.has(key)) {
			last = key;
			continue;
		}
		known.add(key);
		const bucket = after.get(last);
		if (bucket) bucket.push(item);
		else after.set(last, [item]);
	}
	if (after.size === 0) return [...list];
	const first = after.get(null) ?? [];
	const out: T[] = last === null ? [] : [...first];
	for (const item of list) out.push(item, ...(after.get(keyOf(item)) ?? []));
	return last === null ? [...out, ...first] : out;
}

/** The side chats of all versions, with the messages of each thread together. */
export function unionThreads(versions: readonly SyncVersion[]): Map<string, SyncSideChat> {
	const out = new Map<string, SyncSideChat>();
	for (const { sideChats } of versions)
		for (const thread of sideChats) {
			const known = out.get(thread.id);
			out.set(thread.id, known ? { ...known, messages: unionInOrder<Marked<SideChatMessage>>(known.messages, thread.messages, (m) => m.id) } : thread);
		}
	return out;
}

/** The hash that confirms the messages of a save. */
export const messagesHash = (messages: readonly LhMessage[]): string => hashOf(messages.filter((m) => !isCompaction(m)).map(contentOf));

/** A name as it travels. Older app versions had no limit, and a long name must not stop a lesson. */
export const wireName = (name: Numbered<string>): Numbered<string> => ({ ...name, value: syncName(name.value) });

/** True when the parser of another device takes the version. A lesson that the learner made has no limit on this device. */
const canTravel = ({ messages }: SyncVersion): boolean => isLessonSize(messages.filter((m) => !isCompaction(m)));
/** The versions that travel, with the versions of the learner first. A lesson that is too large stays here, and it does not stop the others. */
export function cutVersions({ versions }: Pick<SyncFamily, "versions">): Cut<SyncVersion> & { tooLarge: number } {
	const good = versions.filter(canTravel);
	return { ...cutToBudget<SyncVersion>(good, BUDGETS.versions), tooLarge: versions.length - good.length };
}
export const versionsToSend = (family: Pick<SyncFamily, "versions">): SyncVersion[] => cutVersions(family).items;

/** The lists of a version that travel. The hash of the family has the same ones. */
export interface ItemsToSend extends Pick<SyncVersion, "turns" | "extractions" | "sideChats"> {
	pictures: Marked<ImageSnapshot & { id: string }>[];
	/** How many items have no place. */
	cut: number;
}
export function itemsToSend(version: Pick<SyncVersion, "turns" | "extractions" | "sideChats" | "imageSnapshots">): ItemsToSend {
	const turns = cutToBudget(version.turns, BUDGETS.usage);
	const extractions = cutToBudget(version.extractions, BUDGETS.usage);
	// After the side chats of the learner come the ones where the learner wrote a message.
	const chats = cutToBudget<SyncSideChat>(version.sideChats, BUDGETS.sideChats, (chat) => chat.messages.some(isOwn));
	const messages = cutToBudget(chats.items.flatMap((chat) => chat.messages), BUDGETS.sideMessages);
	const kept = new Set(messages.items);
	const pictures = cutToBudget<ImageSnapshot & { id: string }>(Object.entries(version.imageSnapshots ?? {}).map(([id, image]) => ({ ...image, id })), BUDGETS.pictures);
	return {
		turns: turns.items,
		extractions: extractions.items,
		sideChats: chats.items.map((chat) => ({ ...chat, messages: chat.messages.filter((message) => kept.has(message)) })),
		pictures: pictures.items,
		cut: [turns, extractions, chats, messages, pictures].reduce((sum, { cut }) => sum + cut, 0),
	};
}

/**
 * A version as it travels. `images` gets the bytes of each picture. A phone
 * sends no plan, because the computer makes it again from the messages.
 */
export function wireVersion(version: SyncVersion, from: DeviceKind, images?: Map<string, ImageBytes>): SyncVersion {
	const { tree, imageSnapshots: _snapshots, waits: _waits, ...rest } = onWire<MergedVersion>(version);
	const { turns, extractions, sideChats, pictures } = itemsToSend(version);
	const snapshots = pictures.map(({ id, ...image }) => {
		if (image.data) images?.set(id, { mimeType: image.mimeType, data: image.data });
		return [id, { ...onWire<ImageSnapshot>(image), data: "" }] as const;
	});
	return cleanStoredErrors({
		...rest,
		name: wireName(version.name),
		messages: version.messages.filter((m) => !isCompaction(m)).map((m) => wireMessage(m, images)),
		turns: turns.map(onWire),
		extractions: extractions.map(onWire),
		sideChats: copyJson(sideChats.map((chat) => ({ ...onWire<SyncSideChat>(chat), messages: chat.messages.map(onWire) }))),
		...(snapshots.length > 0 ? { imageSnapshots: Object.fromEntries(snapshots) } : {}),
		// The phone makes the plan from the messages. It needs this one only when they have no good plan.
		...(tree && from === "computer" && fits(tree, BUDGETS.plan) ? { tree } : {}),
	});
}

/**
 * The version of a lesson record. A store gives the numbers of the name and the
 * folder, and the mark that it saved. A lesson that the learner made has the mark `{}`.
 */
export function versionOfRecord(record: ChatRecord, name: Numbered<string>, folder: Numbered<string | null>, mark: Mark): SyncVersion {
	const { messages, createdAt, updatedAt, kind, practiceSource, tree, imageSnapshots } = record;
	return {
		messages,
		name,
		folder,
		createdAt,
		updatedAt,
		...(kind ? { kind } : {}),
		...(practiceSource ? { practiceSource } : {}),
		...(tree ? { tree } : {}),
		...(imageSnapshots ? { imageSnapshots } : {}),
		turns: record.turns ?? [],
		extractions: record.extractions ?? [],
		sideChats: record.sideChats ?? [],
		...markOf(mark),
	};
}
