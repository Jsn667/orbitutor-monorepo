/**
 * ChatStore — the fs JSON adapter (one file per chat in data/chats/).
 *
 * Implements core/ports.ts ChatStore; the record shapes live in
 * core/contracts.ts (ChatRecord/ChatSummary). Idioms: sync fs, tiny
 * records, id-guarded filenames, JSON with tab indentation. Wired in the
 * composition root (src/server/stores.ts); nothing else constructs it.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "#server/config.ts";
import { emit } from "@orbitutor/core/events";
import type { ChatStore } from "@orbitutor/core/ports";
import { lessonOf, type DueLesson } from "@orbitutor/core/practice-due";
import { copyPracticeSource, type PracticeSource } from "@orbitutor/core/practice-source";
import { cleanStoredErrors } from "@orbitutor/core/saved-errors";
import type { ChatRecord, ChatSettings, ChatSummary, ExtractionRunUsage, ImageSnapshot, PlanTree, SideChatThread, TurnUsage } from "@orbitutor/core/contracts";
import { CURRENT_CHAT_VERSION } from "@orbitutor/core/contracts";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { activeProblemOf, danglingQuestionOf, problemCountOf } from "@orbitutor/core/native-messages";
import { phaseAt3Lh } from "@orbitutor/core/phases";
import { nextChange } from "@orbitutor/core/sync/index";
import { putFileSync, removeLeftoverTemps, syncFolder, writeFileAtomicSync, type NewFile } from "./atomic-write.ts";
import { nameOf, syncAfterRename, syncAfterServer } from "./record-sync.ts";

function chatFile(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid chat id: ${id}`);
	return path.join(/* turbopackIgnore: true */ PATHS.chats, `${id}.json`);
}

/** THE SILENCE LAW (push S6, 2026-10-02): chats-changed announces ONLY
 *  list-SHAPE mutations — createChat, renameChat, deleteChat (below,
 *  each emits post-write). The content writers (saveMessages,
 *  appendTurnUsage, appendExtractionUsage, saveSettings, saveTree) are
 *  DELIBERATELY SILENT: saveMessages fires per turn-persist and would
 *  spam the bus, and every list-visible change it causes (title, order,
 *  phase, busy, pendingQuestion) is already announced by turn-started /
 *  turn-settled, which the sidebar refetches on. Silence here is law,
 *  not oversight. */
function createChat(title: string, kind?: "practice", practiceSource?: PracticeSource): ChatRecord {
	const now = new Date().toISOString();
	const record: ChatRecord = {
		id: `chat_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
		title: title.trim() || "Untitled session",
		createdAt: now,
		updatedAt: now,
		messages: [],
		// Practice sessions carry the marker; teach stays ABSENT (absence
		// reads as teach — pre-practice records never migrate).
		...(kind === "practice" ? { kind: "practice" as const } : {}),
		...(kind === "practice" && practiceSource ? { practiceSource: copyPracticeSource(practiceSource) } : {}),
	};
	fs.mkdirSync(PATHS.chats, { recursive: true });
	writeChat(record);
	emit("chats-changed", {});
	return { ...record, version: CURRENT_CHAT_VERSION }; // the in-memory twin of what landed on disk
}

/** THE WRITE CHOKE POINT (schema-versioning wave, owner 2026-10-10): every
 *  record persist goes through here and carries the CURRENT version stamp —
 *  lazy migration means existing files only get stamped on their next write.
 *  A future-version guard lives on the read side (getChat). */
function writeChat(record: ChatRecord): void {
	writeFileAtomicSync(chatFile(record.id), JSON.stringify({ ...record, version: CURRENT_CHAT_VERSION }, null, "\t"), { allowInPlaceFallback: true });
}

/** What a read of a lesson file gives. The sync must know why a lesson is not
 *  there: it never writes to a file that it cannot read (ADR 0005). */
export type ChatRead = { state: "missing" | "unreadable" | "newer" } | { state: "ok"; record: ChatRecord };

export function readChat(id: string): ChatRead {
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ chatFile(id), "utf-8"));
	} catch (error) {
		return { state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable" };
	}
	// Honest refusal (owner ruling 2026-10-10): a record stamped NEWER than
	// this build (the downgrade scenario) reads as absent, never misparsed —
	// the next read-modify-write must not rewrite what it doesn't understand.
	const v = (parsed as { version?: unknown } | null)?.version;
	if (typeof v === "number" && v > CURRENT_CHAT_VERSION) {
		console.error(`[chat ${id}] record stamped with schema version ${v} > ${CURRENT_CHAT_VERSION} — this app build is older; refusing to read it`);
		return { state: "newer" };
	}
	if (typeof parsed !== "object" || parsed === null) return { state: "unreadable" };
	return { state: "ok", record: cleanStoredErrors(parsed as ChatRecord) };
}

function getChat(id: string): ChatRecord | null {
	const read = readChat(id);
	return read.state === "ok" ? read.record : null;
}

/** For the store of the families (sync-records.ts). No fallback that writes
 *  directly into the file: a stop there would leave a half lesson. The caller
 *  emits the event after its last write. */
export function putSyncedChat(id: string, content: NewFile): void {
	fs.mkdirSync(PATHS.chats, { recursive: true });
	putFileSync(chatFile(id), content);
}
export const chatFileText = (record: ChatRecord): string => JSON.stringify({ ...record, version: CURRENT_CHAT_VERSION }, null, "\t");
/** Throws when the file stays there. A missing file is not an error. */
export function removeChatFile(id: string): void {
	try {
		fs.unlinkSync(chatFile(id));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	removeLeftoverTemps(chatFile(id));
}
/** The names of the lesson files are on the disk. Call it before another copy of a lesson goes away. */
export const syncChatsFolder = (): void => syncFolder(PATHS.chats);
/** The exact ids of the lesson files. */
export function chatIds(): string[] {
	try {
		return fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

/** Changes with each write of a lesson file, also by another program. Null: no file. */
export function chatStamp(id: string): string | null {
	const stat = fs.statSync(/* turbopackIgnore: true */ chatFile(id), { bigint: true, throwIfNoEntry: false });
	return stat ? `${stat.ino}:${stat.size}:${stat.mtimeNs}` : null;
}

/** The lessons that getLesson read, each with the stamp of its file. A write
 *  replaces the file, so the stamp changes, also when another process writes. */
const lessons = new Map<string, { stamp: string; lesson: DueLesson | null }>();

function getLesson(id: string): DueLesson | null {
	let stamp: string | null = null;
	try {
		stamp = chatStamp(id);
	} catch {
		/* not a chat id, or the disk refuses the read */
	}
	if (stamp === null) {
		lessons.delete(id);
		return null;
	}
	const known = lessons.get(id);
	if (known?.stamp === stamp && known.lesson) return known.lesson;
	const record = getChat(id);
	// A failed read can be temporary, so the next call reads again. Only the
	// log line comes one time for each version of the file.
	if (!record && known?.stamp !== stamp) console.error(`[chat ${id}] the lesson cannot be read; its due steps do not show`);
	const lesson = record && lessonOf(record);
	lessons.set(id, { stamp, lesson });
	return lesson;
}

/** The sidebar's summary of one record (shared with the hosted Postgres
 *  adapter, src/store/pg/chats.ts). Null when the record's messages fail the
 *  projection: per-record isolation (Wave B) — a record whose messages fail
 *  (e.g. pre-Wave-B UIMessage-format scratch — the zero-back-compat wipe
 *  makes these "corrupt") must not blank the whole sidebar — same isolation
 *  getChat's per-file catch gives. */
export function chatSummaryOf(record: ChatRecord): ChatSummary | null {
	const { messages, tree: _tree, turns: _turns, extractions: _extractions, imageSnapshots: _imageSnapshots, sideChats: _sideChats, sync: _sync, ...summary } = record;
	try {
		return {
			// turns and extractions stay out of the list payload (list =
			// summaries; usage aggregates ride the full record, the picker
			// never needs them).
			...summary,
			// Normalized kind: absent record field reads as teach.
			kind: summary.kind ?? "teach",
			messageCount: messages.length,
			// Record-derived status for the session picker: phase from the
			// transcript's explicit events (probe_done concluded / verdict
			// accepted — docs/archive/probe-teach-split.md §4), pending question
			// from the native dangling-call scan. Wave D: both folds read
			// the NATIVE record (core/phases.ts phaseAt3Lh +
			// native-messages.ts danglingQuestionOf). Liveness (busy) is
			// NOT record-derived — the API route merges it (ChatListItem).
			phase: phaseAt3Lh(messages),
			pendingQuestion: danglingQuestionOf(messages) !== null,
			// Practice: a posed problem with no conclude (the sidebar's
			// "Problem waiting"); false on teaching sessions, which
			// have no problem tool.
			pendingProblem: activeProblemOf(messages) !== null,
			// Practice: all problems posed through a clean result (the
			// phone's Practice tab count; done = this, less the waiting one).
			problemCount: problemCountOf(messages),
		};
	} catch (err) {
		console.error(`[chat ${summary.id}] summary projection failed:`, err);
		return null;
	}
}

function listChats(): ChatSummary[] {
	try {
		fs.mkdirSync(PATHS.chats, { recursive: true });
		return fs
			.readdirSync(/* turbopackIgnore: true */ PATHS.chats)
			.filter((f) => f.endsWith(".json"))
			.map((f) => getChat(f.slice(0, -5)))
			.filter((r): r is ChatRecord => r !== null)
			.map(chatSummaryOf)
			.filter((s) => s !== null)
			.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	} catch {
		return [];
	}
}

/** Persist the full native message list (the record IS the agent state —
 *  Wave B: replay is state.messages = record.messages). SILENT by the
 *  events law — see the SILENCE LAW comment at createChat. */
function saveMessages(id: string, messages: LhMessage[], { byServer = false } = {}): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	const sync = byServer ? syncAfterServer(record, messages) : undefined;
	if (sync) record.sync = sync;
	// Side-delivery watermarks are part of the appended native entries,
	// so input + updates commit together without mutating thread history.
	record.messages = messages;
	record.updatedAt = new Date().toISOString();
	writeChat(record);
}

/** The snapshot id is the SHA-256 of the image bytes (shared with the hosted adapter). */
export function assertImageSnapshotIdentity(snapshotId: string, image: ImageSnapshot): void {
	if (!/^[a-f0-9]{64}$/.test(snapshotId) || createHash("sha256").update(Buffer.from(image.data, "base64")).digest("hex") !== snapshotId) {
		throw new Error("Invalid image snapshot identity");
	}
}

/** A synchronous read/merge/write keeps concurrent worker and turn writes from losing snapshots. */
function saveImageSnapshot(id: string, snapshotId: string, image: ImageSnapshot): void {
	assertImageSnapshotIdentity(snapshotId, image);
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	if (record.imageSnapshots?.[snapshotId]) return;
	record.imageSnapshots = { ...record.imageSnapshots, [snapshotId]: {
		mimeType: image.mimeType, data: image.data, width: image.width, height: image.height,
	} };
	writeChat(record);
}

/** Append one usage entry to the record's turn log — idempotent per
 * turn id: each REQUEST carries its own id, so a replay of the same turn's
 * persist appends once, while continuation turns (which share a response
 *  message id) each keep their usage. */
function appendTurnUsage(id: string, entry: TurnUsage): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.turns = record.turns?.some((t) => t.id === entry.id)
		? record.turns
		: [...(record.turns ?? []), entry];
	writeChat(record);
}

/** Append one extraction-run usage entry to the record's extractions
 * log — idempotent per startedAt: a retry that reaches the append twice
 * (abort replays) does not double-count spend. */
function appendExtractionUsage(id: string, entry: ExtractionRunUsage): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.extractions = record.extractions?.some((r) => r.startedAt === entry.startedAt)
		? record.extractions
		: [...(record.extractions ?? []), entry];
	writeChat(record);
}

/** Persist the per-chat model/thinking settings — replace-whole (the
 * picker sends the complete object; absent = config defaults). */
function saveSettings(id: string, settings: ChatSettings): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	// Like saveTree: a settings tweak is not conversation activity, so it
	// deliberately does NOT bump updatedAt (sidebar order must not churn).
	record.settings = settings;
	writeChat(record);
}

/** Rename a session (the header's click-to-edit title, 2026-09-17). Like
 * saveSettings, a rename is NOT conversation activity: updatedAt stays put
 * so sidebar order never churns. Same fallback as createChat — the empty
 * string becomes "Untitled session" (the API gate rejects it first; this
 * is the honest floor for any other caller). */
function renameChat(id: string, title: string): ChatRecord {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	const last = nameOf(record);
	record.title = title.trim() || "Untitled session";
	// The number of the change, for the sync. The learner named the lesson, so
	// it is a lesson of the learner now, also when another device sent it.
	record.sync = syncAfterRename(record, { value: record.title, change: nextChange(last.change, Date.now()), by: "computer" });
	writeChat(record);
	emit("chats-changed", {});
	return record;
}

/** Delete the session record file entirely (session-deletion wave 6,
 *  owner 2026-09-22). False when the id is unknown — the route turns that
 *  into a 404. The record's graph traces and jobs are the route's
 *  choreography (core/graph-deletion.ts), not the store's. */
function deleteChat(id: string): boolean {
	try {
		fs.unlinkSync(chatFile(id));
		removeLeftoverTemps(chatFile(id));
		emit("chats-changed", {}); // only a real removal — the present-entry law
		return true;
	} catch {
		return false; // never existed, already deleted, or unreadable — same answer
	}
}

/** Persist the session plan tree (plan tools call this in execute). */
function saveTree(id: string, tree: PlanTree): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.tree = tree;
	// Deliberately does NOT bump updatedAt: tree mutations piggyback on the
	// turn's saveMessages, and sidebar ordering shouldn't churn on tree edits.
	writeChat(record);
}

/** Side-question threads (2026-11-02): one synchronous read-modify-write,
 *  so a concurrent turn's saveMessages (which re-reads the record) never
 *  loses a thread and a thread write never loses messages. Null when the
 *  chat is gone (a side answer finishing after session deletion). Silent
 *  and not conversation activity, like saveSettings. */
function updateSideChats(id: string, update: (threads: SideChatThread[]) => SideChatThread[]): SideChatThread[] | null {
	const record = getChat(id);
	if (!record) return null;
	const next = update(record.sideChats ?? []);
	if (next.length > 0) record.sideChats = next;
	else delete record.sideChats;
	writeChat(record);
	return next;
}

export const chatStore: ChatStore = {
	createChat,
	getChat,
	getLesson,
	listChats,
	saveMessages,
	saveImageSnapshot,
	saveTree,
	saveSettings,
	renameChat,
	deleteChat,
	appendTurnUsage,
	appendExtractionUsage,
	updateSideChats,
};
