/**
 * ChatStore on SQLite (issue 09). It implements the fork's port
 * (`src/core/ports.ts`) with the same rules as the desktop's fs adapter
 * (`src/store/chats.ts`):
 * - a rename, a settings change and a plan tree change do not change `updatedAt`;
 * - usage appends are idempotent (turn id, extraction `startedAt`);
 * - a record with a newer schema version reads as absent;
 * - an image snapshot id must be the SHA-256 of its bytes.
 *
 * `chat-rows.ts` has the rows. The summary index (`chat_summaries`) is written
 * in the same transaction, so `listChats` never reads messages. Each local
 * write adds an outbox row for the lesson family; `importChat` (the mirror and
 * the golden import) does not.
 *
 * The marks of a sync (ADR 0005): when the learner continues or renames a
 * version from another device, it becomes a version of the learner. Every other
 * write keeps the mark. The mirror never changes a lesson of this phone.
 */
import {
	CURRENT_CHAT_VERSION,
	lessonOf,
	type ChatRecord,
	type ChatStore,
	type ChatSummary,
	type ImageSnapshot,
	type LhMessage,
} from "@/lib/shared";
import type { ChatDeleteMode } from "@orbitutor/core/graph-deletion";
import { copyPracticeSource } from "@orbitutor/core/practice-source";
import type { StudyChat } from "@orbitutor/core/study-summary";
import type { SyncVersion } from "@orbitutor/core/sync/index";

import {
	CHAT_ID,
	infoOfRow,
	isValidImage,
	newInfo,
	type ChatRow,
	type ChatRows,
	type Origin,
	type VersionInfo,
} from "./chat-rows";
import type { OutboxWriter } from "./outbox";
import type { SqlDatabase } from "./sql";
import { phoneClock, syncRules } from "./sync-rules";

export { RECORD_FIELDS, summaryOf, type Origin } from "./chat-rows";

export interface ChatStoreDeps {
	db: SqlDatabase;
	rows: ChatRows;
	outbox: OutboxWriter;
	/** Moves one version of a lesson of this phone to the Trash (`family-store.ts`). */
	moveToTrash: (id: string, mode: ChatDeleteMode) => boolean;
	now: () => string;
	/** 8 random hex characters for a new session id. */
	randomHex: () => string;
}

export interface LocalChatStore extends ChatStore {
	/**
	 * Writes a whole record as it is (keeps `updatedAt` and `version`), with no
	 * outbox row. For the mirror and the golden import. It refuses a record with a
	 * newer schema version, and a mirror copy of a lesson of this phone (false).
	 * A record with no `imageSnapshots` keeps the stored images.
	 */
	importChat(record: ChatRecord, origin: Origin): boolean;
	/** Writes one session list row as it is, with no record (the mirror's list). */
	importSummary(summary: ChatSummary, origin: Origin): void;
	/** Removes a mirror copy, with no delete record. It never removes a lesson of this phone. */
	forgetChat(id: string): void;
	/** The origin of a session's list row, or null. */
	originOf(id: string): Origin | null;
	/** True for a lesson that belongs to this phone: made here, or here from a sync. */
	isPhoneLesson(id: string): boolean;
	/** What the study days need of a lesson, without the messages that cannot be read. Never save it. */
	studyChat(id: string): StudyChat | null;
	/** Moves a lesson of this phone to the Trash. The default keeps its ideas. */
	deleteChat(id: string, mode?: ChatDeleteMode): boolean;
}

export function defaultRandomHex(): string {
	const bytes = new Uint8Array(4);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function createChatStore(deps: ChatStoreDeps): LocalChatStore {
	const { db, rows, outbox, now, randomHex } = deps;

	function checkId(id: string): void {
		if (!CHAT_ID.test(id)) throw new Error(`Invalid chat id: ${id}`);
	}

	function getChat(id: string): ChatRecord | null {
		const row = rows.rowOf(id);
		return row ? rows.recordOf(row) : null;
	}

	function mustGet(id: string): ChatRecord {
		const record = getChat(id);
		if (!record) throw new Error(`Chat not found: ${id}`);
		return record;
	}

	function originOf(id: string): Origin | null {
		return (
			db.first<{ origin: Origin }>("SELECT origin FROM chat_summaries WHERE chat_id = ?", id)
				?.origin ?? null
		);
	}
	function isPhoneLesson(id: string): boolean {
		const origin = originOf(id) ?? rows.rowOf(id)?.origin ?? null;
		return origin === "local" || origin === "synced";
	}

	/** A change of a mirror copy makes it a lesson of the learner. */
	const infoNow = (id: string): VersionInfo => {
		const row = rows.rowOf(id);
		return row && row.origin !== "mirror" ? infoOfRow(row) : newInfo(id, "local");
	};
	const asOwn = (info: VersionInfo): VersionInfo => ({ ...info, origin: "local", mark: {} });

	/** A local write: the row and the list row, plus an outbox row for the family. */
	function commit(record: ChatRecord, info = infoNow(record.id)): void {
		const stamped = { ...record, version: CURRENT_CHAT_VERSION };
		rows.writeRow(stamped, info);
		rows.writeSummary(stamped, info.origin);
		outbox.add("chat", info.family, "put");
	}

	/** True when the new list has another lesson, and not only another entry of the app. */
	function isContinued(row: ChatRow, before: LhMessage[], after: LhMessage[]): boolean {
		if (row.carrier === null) return true;
		const { trashKey } = syncRules();
		return trashKey({ messages: before }) !== trashKey({ messages: after });
	}

	return {
		createChat(title, kind, practiceSource) {
			const stamp = now();
			const record: ChatRecord = {
				id: `chat_${Date.parse(stamp).toString(36)}_${randomHex()}`,
				title: title.trim() || "Untitled session",
				createdAt: stamp,
				updatedAt: stamp,
				messages: [],
				...(kind === "practice" ? { kind: "practice" as const } : {}),
				...(kind === "practice" && practiceSource
					? { practiceSource: copyPracticeSource(practiceSource) }
					: {}),
			};
			const info = newInfo(record.id, "local");
			info.name.change = Date.parse(stamp);
			db.transaction(() => commit(record, info));
			return { ...record, version: CURRENT_CHAT_VERSION };
		},

		getChat,

		// The due list asks for many lessons, so this reads no messages and no pictures (ADR 0003).
		getLesson(id) {
			const row = rows.lessonRowOf(id);
			return row && lessonOf(row);
		},

		listChats() {
			return db
				.all<{ json: string }>("SELECT json FROM chat_summaries ORDER BY updated_at DESC")
				.map((row) => JSON.parse(row.json) as ChatSummary);
		},

		saveMessages(id, messages) {
			db.transaction(() => {
				const record = mustGet(id);
				const info = infoNow(id);
				const next = isContinued(rows.rowOf(id)!, record.messages, messages) ? asOwn(info) : info;
				rows.writeMessages(id, messages);
				commit({ ...record, messages, updatedAt: now() }, next);
			});
		},

		saveImageSnapshot(id, snapshotId, image: ImageSnapshot) {
			if (!isValidImage(snapshotId, image)) throw new Error("Invalid image snapshot identity");
			db.transaction(() => {
				const record = mustGet(id);
				if (record.imageSnapshots?.[snapshotId]) return;
				rows.writeImage(id, snapshotId, image);
				// The image is part of the record: stamp the version as the desktop does.
				commit(record);
			});
		},

		saveTree(id, tree) {
			db.transaction(() => commit({ ...mustGet(id), tree }));
		},

		appendTurnUsage(id, entry) {
			db.transaction(() => {
				const record = mustGet(id);
				if (record.turns?.some((t) => t.id === entry.id)) return;
				commit({ ...record, turns: [...(record.turns ?? []), entry] });
			});
		},

		appendExtractionUsage(id, entry) {
			db.transaction(() => {
				const record = mustGet(id);
				if (record.extractions?.some((r) => r.startedAt === entry.startedAt)) return;
				commit({ ...record, extractions: [...(record.extractions ?? []), entry] });
			});
		},

		saveSettings(id, settings) {
			db.transaction(() => commit({ ...mustGet(id), settings }));
		},

		renameChat(id, title) {
			return db.transaction(() => {
				const record = { ...mustGet(id), title: title.trim() || "Untitled session" };
				const info = infoNow(id);
				// The rule for the change number is in one place. It reads only the name.
				const { name } = syncRules().renameVersion(
					{ name: { ...info.name, value: record.title } } as SyncVersion,
					record.title,
					phoneClock(now()),
				);
				commit(record, { ...asOwn(info), name: { change: name.change, by: name.by } });
				return { ...record, version: CURRENT_CHAT_VERSION };
			});
		},

		deleteChat(id, mode = "preserve-graph") {
			return rows.rowOf(id) !== null && isPhoneLesson(id) && deps.moveToTrash(id, mode);
		},

		updateSideChats(id, update) {
			return db.transaction(() => {
				const record = getChat(id);
				if (!record) return null;
				const next = update(record.sideChats ?? []);
				const { sideChats: _old, ...rest } = record;
				commit(next.length > 0 ? { ...rest, sideChats: next } : rest);
				return next;
			});
		},

		importChat(record, origin) {
			checkId(record.id);
			if (typeof record.version === "number" && record.version > CURRENT_CHAT_VERSION) return false;
			if (origin === "mirror" && isPhoneLesson(record.id)) return false;
			db.transaction(() => {
				rows.writeRow(record, newInfo(record.id, origin));
				rows.writeMessages(record.id, record.messages);
				// The Mac's record answer has no image bytes: keep the stored images then.
				if (record.imageSnapshots) {
					db.run("DELETE FROM image_snapshots WHERE chat_id = ?", record.id);
					for (const [snapshotId, image] of Object.entries(record.imageSnapshots)) {
						// An entry with a bad id, type or hash is skipped, never written as a file.
						if (isValidImage(snapshotId, image)) rows.writeImage(record.id, snapshotId, image);
					}
				}
				rows.writeSummary(record, origin);
			});
			return true;
		},

		importSummary(summary, origin) {
			checkId(summary.id);
			if (origin === "mirror" && isPhoneLesson(summary.id)) return;
			rows.writeListRow(summary, origin);
		},

		forgetChat(id) {
			if (!CHAT_ID.test(id) || isPhoneLesson(id)) return;
			db.transaction(() => void rows.removeRow(id));
		},

		studyChat(id) {
			const row = rows.rowOf(id);
			return row && rows.countedOf(row);
		},

		originOf,
		isPhoneLesson,
	};
}
