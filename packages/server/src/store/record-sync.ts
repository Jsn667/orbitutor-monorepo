/**
 * What a lesson record saves for the sync (ADR 0005): the change number of its
 * name, and the device that sent it. Pure functions.
 *
 * An older app keeps the field `sync`, but it does not update it. Thus a saved
 * number counts only while its value is the title, and a mark counts only while
 * the lesson has the same last message.
 */
import type { ChatRecord, RecordSync, SideChatThread } from "@orbitutor/core/contracts";
import { asOwn, comparedOf, type Mark, type Numbered, type SyncVersion } from "@orbitutor/core/sync/index";

const isNumbered = (value: unknown): value is { value: unknown; change: number; by: Numbered<unknown>["by"] } => {
	const { change, by } = (value ?? {}) as { change?: unknown; by?: unknown };
	return typeof change === "number" && (by === "computer" || by === "phone");
};

/** The number of a value. A different value is a change by an older app, or by a path that does not know the numbers. */
export function numberedOf<T>(value: T, saved: unknown): Numbered<T> {
	if (!isNumbered(saved)) return { value, change: 0, by: "computer" };
	const { change, by } = saved;
	return saved.value === value ? { value, change, by } : { value, change: change + 1, by: "computer" };
}

export const nameOf = (record: ChatRecord): Numbered<string> => numberedOf(record.title, record.sync?.name);

function lastOf(messages: ChatRecord["messages"]): { messages: number; last: string } {
	const { ids, core } = comparedOf(messages);
	return { messages: core, last: ids[core - 1] ?? "" };
}

/** `{}` for a lesson of the learner. A lesson that the learner continued is one too. */
export function markOf(record: ChatRecord): Mark {
	const mark = record.sync?.mark;
	if (typeof mark?.carrier !== "string") return {};
	const now = lastOf(record.messages);
	if (mark.messages !== now.messages || mark.last !== now.last) return {};
	return { carrier: mark.carrier, ...(mark.relayed ? { relayed: true as const } : {}) };
}

/** The field `sync` for a version that goes into a lesson file. */
export function recordSyncOf(version: SyncVersion): RecordSync | undefined {
	const { name, carrier, relayed, messages } = version;
	const mark = carrier === undefined ? undefined : { carrier, ...(relayed ? { relayed } : {}), ...lastOf(messages) };
	const numbered = name.change !== 0 || name.by !== "computer";
	if (!mark && !numbered) return undefined;
	return { ...(numbered ? { name } : {}), ...(mark ? { mark } : {}) };
}

export const threadWithoutMarks = (thread: SideChatThread): SideChatThread => ({ ...asOwn(thread), messages: thread.messages.map(asOwn) });

/**
 * A copy that can leave the server. A phone must never learn the id of another
 * phone, so all marks go away, also the ones inside the lists.
 */
export function withoutMarks<T extends Partial<ChatRecord>>(record: T): T {
	const { sync: _sync, ...rest } = record;
	const out = rest as unknown as T;
	if (out.turns) out.turns = out.turns.map(asOwn);
	if (out.extractions) out.extractions = out.extractions.map(asOwn);
	if (out.sideChats) out.sideChats = out.sideChats.map(threadWithoutMarks);
	if (out.imageSnapshots) out.imageSnapshots = Object.fromEntries(Object.entries(out.imageSnapshots).map(([id, image]) => [id, asOwn(image)]));
	return out;
}
