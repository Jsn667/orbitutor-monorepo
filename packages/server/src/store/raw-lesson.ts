/**
 * Lessons that the sync rules cannot read (ADR 0005, section 4): a message has
 * no id, or two messages have the same id. The learner sees such a lesson and
 * can delete it, so the Trash must take it. Its record stays as it is (`raw`).
 * The rules get a version that has only the good messages. In the place of each
 * other message there is an empty one with an id of its own.
 *
 * Such a lesson never syncs, and nothing writes a changed copy of it.
 */
import { createHash } from "node:crypto";
import type { ChatRecord } from "@orbitutor/core/contracts";
import type { LhMessage } from "@orbitutor/core/native-messages";
import type { Numbered, SyncVersion } from "@orbitutor/core/sync/index";

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isMessage = (value: unknown): value is LhMessage =>
	isObject(value) && typeof value.id === "string" && value.id !== "" && typeof value.role === "string" && (typeof value.content === "string" || Array.isArray(value.content));
const isListOf = (value: unknown, isGood: (item: Record<string, unknown>) => boolean): boolean => value === undefined || (Array.isArray(value) && value.every((item) => isObject(item) && isGood(item)));

/** True when the sync rules can read the record. */
export function isCleanLesson(record: ChatRecord): boolean {
	const { title, messages, turns, extractions, sideChats } = record;
	if (typeof title !== "string" || !Array.isArray(messages) || !messages.every(isMessage)) return false;
	if (new Set(messages.map((m) => m.id)).size !== messages.length) return false;
	return isListOf(turns, () => true) && isListOf(extractions, () => true) && isListOf(sideChats, (chat) => Array.isArray(chat.messages) && chat.messages.every(isObject));
}

const textOr = (value: unknown, other: string): string => (typeof value === "string" ? value : other);

export function versionOfRaw(record: ChatRecord, folder: Numbered<string | null>): SyncVersion {
	const seen = new Set<string>();
	const messages = (Array.isArray(record.messages) ? (record.messages as unknown[]) : []).map((m, i): LhMessage => {
		if (isMessage(m) && !seen.has(m.id)) {
			seen.add(m.id);
			return m;
		}
		const id = createHash("sha256").update(`${i}\n${JSON.stringify(m)}`).digest("hex").slice(0, 32);
		return { id: `odd_${id}`, role: "user", content: "", timestamp: 0 };
	});
	return {
		messages,
		name: { value: textOr(record.title, "Untitled session"), change: 0, by: "computer" },
		folder,
		createdAt: textOr(record.createdAt, ""),
		updatedAt: textOr(record.updatedAt, ""),
		...(record.kind ? { kind: record.kind } : {}),
		turns: [],
		extractions: [],
		sideChats: [],
	};
}

/** The good message ids of a record in each state, for the rules about ideas. */
export const messageIdsOf = (record: ChatRecord): string[] => (Array.isArray(record.messages) ? (record.messages as unknown[]) : []).filter(isMessage).map((m) => m.id);
