/**
 * The comparison of two versions of a lesson, and the parts of a version
 * (ADR 0005, section 2). The comparison uses the message ids, never the texts.
 */
import type { ChatRecord, SideChatMessage, SideChatThread } from "../contracts/chat.ts";
import { userFacingTextOf, type LhMarkerMessage, type LhMessage } from "../native-messages.ts";
import { cleanStoredErrors } from "../saved-errors.ts";
import { cutName } from "../lesson-name.ts";
import { cutToBudget, onWire } from "./budget.ts";
import { copyJson, hashOf } from "./hash.ts";
import type { ImageBytes } from "./images.ts";
import { BUDGETS } from "./limits.ts";
import { contentOf, wireMessage } from "./message.ts";
import type { DeviceKind, Numbered, SyncFamily, SyncVersion } from "./types.ts";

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
export function unionThreads(versions: readonly SyncVersion[]): Map<string, SideChatThread> {
	const out = new Map<string, SideChatThread>();
	for (const { sideChats } of versions)
		for (const thread of sideChats) {
			const known = out.get(thread.id);
			out.set(thread.id, known ? { ...known, messages: unionInOrder<SideChatMessage>(known.messages, thread.messages, (m) => m.id) } : thread);
		}
	return out;
}

/** The hash that confirms the messages of a save. */
export const messagesHash = (messages: readonly LhMessage[]): string => hashOf(messages.filter((m) => !isCompaction(m)).map(contentOf));

/** A name as it travels. Older app versions had no limit, and a long name must not stop a lesson. */
export const wireName = (name: Numbered<string>): Numbered<string> => ({ ...name, value: cutName(name.value) });

/** The versions that travel. The first ones are the versions of the learner on this device. */
export const versionsToSend = ({ versions }: Pick<SyncFamily, "versions">): SyncVersion[] => cutToBudget<SyncVersion>(versions, BUDGETS.versions).items;

/** The side chats and the usage lines of a version that travel. The hash of the family has the same ones. */
export const itemsToSend = ({ turns, extractions, sideChats }: Pick<SyncVersion, "turns" | "extractions" | "sideChats">): Pick<SyncVersion, "turns" | "extractions" | "sideChats"> => ({
	turns: cutToBudget(turns, BUDGETS.usage).items,
	extractions: cutToBudget(extractions, BUDGETS.usage).items,
	sideChats: cutToBudget(sideChats, BUDGETS.sideChats).items,
});

/**
 * A version as it travels. `images` gets the bytes of each picture. A phone
 * sends no plan, because the computer makes it again from the messages.
 */
export function wireVersion(version: SyncVersion, from: DeviceKind, images?: Map<string, ImageBytes>): SyncVersion {
	const { tree, imageSnapshots, ...rest } = onWire(version);
	const { turns, extractions, sideChats } = itemsToSend(version);
	const snapshots = Object.entries(imageSnapshots ?? {}).map(([id, image]) => {
		if (image.data) images?.set(id, { mimeType: image.mimeType, data: image.data });
		return [id, { ...image, data: "" }] as const;
	});
	return cleanStoredErrors({
		...rest,
		name: wireName(version.name),
		messages: version.messages.filter((m) => !isCompaction(m)).map((m) => wireMessage(m, images)),
		turns: turns.map(onWire),
		extractions: extractions.map(onWire),
		sideChats: copyJson(sideChats.map(onWire)),
		...(snapshots.length > 0 ? { imageSnapshots: Object.fromEntries(snapshots) } : {}),
		...(tree && from === "computer" ? { tree } : {}),
	});
}

/** The version of a lesson record. A store gives the numbers of the name and the folder. */
export function versionOfRecord(record: ChatRecord, name: Numbered<string>, folder: Numbered<string | null>): SyncVersion {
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
	};
}
