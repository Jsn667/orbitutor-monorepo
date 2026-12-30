/**
 * What a lesson record saves for the sync (ADR 0005): the change number of its
 * name, and the device that sent it. Pure functions.
 *
 * An older app keeps the field `sync`, but it does not update it. Thus a saved
 * number counts only while its value is the title, and a mark counts only while
 * the lesson has the same last message.
 */
import type { ChatRecord, RecordSync, SideChatThread } from "@orbitutor/core/contracts";
import { asOwn, comparedOf, type Mark, type MergedVersion, type Numbered } from "@orbitutor/core/sync/index";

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

const isLast = (record: ChatRecord, saved: { messages: number; last: string }): boolean => {
	const now = lastOf(record.messages);
	return saved.messages === now.messages && saved.last === now.last;
};

/** `{}` for a lesson of the learner. A lesson that the learner continued is one too. */
export function markOf(record: ChatRecord): Mark {
	const mark = record.sync?.mark;
	if (typeof mark?.carrier !== "string" || !isLast(record, mark)) return {};
	return { carrier: mark.carrier, ...(mark.relayed ? { relayed: true as const } : {}) };
}

/**
 * True while another device made the version, or added its last messages. Then
 * nothing in it starts by itself: a phone can put own messages of the learner in
 * a new sequence. Each new code that starts work without the learner must check this.
 */
export const waitsForLearner = (record: ChatRecord): boolean =>
	markOf(record).carrier !== undefined || (typeof record.sync?.waits === "object" && isLast(record, record.sync.waits));

/** The server itself added messages. The learner did not continue the lesson, so its marks stay. */
export function syncAfterServer(record: ChatRecord, messages: ChatRecord["messages"]): RecordSync | undefined {
	const { mark, waits, ...rest } = record.sync ?? {};
	if (!waitsForLearner(record)) return record.sync;
	const now = lastOf(messages);
	return { ...rest, ...(mark && isLast(record, mark) ? { mark: { ...mark, ...now } } : {}), ...(waits && isLast(record, waits) ? { waits: now } : {}) };
}

/**
 * The learner named the lesson, so it is a lesson of the learner now. But the
 * learner did not continue it, so it still waits. Each write of `sync` keeps
 * `mark` or `waits`, unless the learner continued the lesson.
 */
export const syncAfterRename = (record: ChatRecord, name: RecordSync["name"]): RecordSync => ({ name, ...(waitsForLearner(record) ? { waits: lastOf(record.messages) } : {}) });

/** The field `sync` for a version that goes into a lesson file. */
export function recordSyncOf(version: MergedVersion): RecordSync | undefined {
	const { name, carrier, relayed, waits, messages } = version;
	const mark = carrier === undefined ? undefined : { carrier, ...(relayed ? { relayed } : {}), ...lastOf(messages) };
	const numbered = name.change !== 0 || name.by !== "computer";
	if (!mark && !numbered && !waits) return undefined;
	return { ...(numbered ? { name } : {}), ...(mark ? { mark } : {}), ...(waits ? { waits: lastOf(messages) } : {}) };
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
