/**
 * The comparison of two versions of a lesson, and the parts of a version
 * (ADR 0005, section 2). The comparison uses the message ids, never the texts.
 */
import type { ChatRecord, SideChatMessage, SideChatThread } from "../contracts/chat.ts";
import { createTree } from "../plan-tree.ts";
import type { PlanTree } from "../contracts/plan.ts";
import { userFacingTextOf, type LhMarkerMessage, type LhMessage } from "../native-messages.ts";
import { cleanStoredErrors } from "../saved-errors.ts";
import { canonicalJson, hashOf } from "./hash.ts";
import { detachImages, type ImageBytes } from "./images.ts";
import { SYNC_LIMITS } from "./limits.ts";
import type { DeviceKind, Numbered, SyncVersion } from "./types.ts";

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

/** The plan of the last good `plan_init` result in the messages, or null. */
export function planOf(messages: readonly LhMessage[]): PlanTree | null {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role !== "toolResult" || m.toolName !== "plan_init" || m.isError) continue;
		const tree = planFrom((m.details as { ok?: unknown; tree?: unknown } | null | undefined)?.tree);
		if (tree) return tree;
	}
	return null;
}

/** A checked copy of a plan, or null. */
export function planFrom(raw: unknown): PlanTree | null {
	const { nodes, edges } = (raw ?? {}) as { nodes?: unknown; edges?: unknown };
	if (!Array.isArray(nodes) || !Array.isArray(edges)) return null;
	if (nodes.length > SYNC_LIMITS.planSteps || edges.length > SYNC_LIMITS.planEdges) return null;
	if (nodes.some((node) => node?.summary !== undefined && typeof node.summary !== "string")) return null;
	try {
		return createTree(
			nodes.map(({ id, title, summary }) => ({ id, title, ...(summary === undefined ? {} : { summary }) })),
			edges.map(({ from, to }) => ({ from, to })),
		);
	} catch {
		return null;
	}
}

/** A message as it travels: no raw provider text, no bytes of pictures and no invert switch. */
export function wireMessage(message: LhMessage, images?: Map<string, ImageBytes>): LhMessage {
	const copy = detachImages(message, images);
	cleanStoredErrors({ messages: [copy] });
	if (copy.role !== "custom" || copy.customType !== "subagent-steer" || !copy.details) return copy;
	const { ui: _ui, ...details } = copy.details as Record<string, unknown>;
	return { ...copy, details };
}

/** The same text for two equal messages, on each device. */
export const contentOf = (message: LhMessage): string => canonicalJson(wireMessage(message));

/** The hash that confirms the messages of a save. */
export const messagesHash = (messages: readonly LhMessage[]): string => hashOf(messages.filter((m) => !isCompaction(m)).map(contentOf));

/**
 * A version as it travels. `images` gets the bytes of each picture. A phone
 * sends no plan, because the computer makes it again from the messages.
 */
export function wireVersion(version: SyncVersion, from: DeviceKind, images?: Map<string, ImageBytes>): SyncVersion {
	const { tree, imageSnapshots, ...rest } = version;
	const snapshots = Object.entries(imageSnapshots ?? {}).map(([id, image]) => {
		if (image.data) images?.set(id, { mimeType: image.mimeType, data: image.data });
		return [id, { ...image, data: "" }] as const;
	});
	return cleanStoredErrors({
		...rest,
		messages: version.messages.filter((m) => !isCompaction(m)).map((m) => wireMessage(m, images)),
		sideChats: structuredClone(version.sideChats),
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
