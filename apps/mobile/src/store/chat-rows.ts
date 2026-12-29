/**
 * The rows of the lessons: how a record becomes rows, and rows become a record.
 * `chat-store.ts` (the port of the lesson engine) and `family-store.ts` (the
 * sync) use the same functions, so both write a lesson in the same way.
 *
 * One row for each message; a save rewrites only the rows from the first
 * changed message. A picture of a message that came in a sync is a file, and
 * its row has only the id. `read` puts the bytes back.
 */
import type { DueLesson } from "@orbitutor/core/practice-due";
import type { StudyChat } from "@orbitutor/core/study-summary";
import type { Mark, Numbered } from "@orbitutor/core/sync/index";

import {
	CURRENT_CHAT_VERSION,
	activeProblemOf,
	danglingQuestionOf,
	phaseAt3Lh,
	problemCountOf,
	type ChatRecord,
	type ChatSummary,
	type ImageSnapshot,
	type LhMessage,
} from "@/lib/shared";

import { imageFileName, isImageId, sha256OfBase64, type ImageFiles } from "./image-files";
import type { Pictures } from "./pictures";
import { cleanMessageText, cleanSideChatText } from "./schema-v2";
import { isMessage, savedOrNull } from "./saved-json";
import type { SqlDatabase } from "./sql";
import { syncRules } from "./sync-rules";

/**
 * `local`: the learner made or continued the version on this phone. `synced`:
 * it came in a sync, so it also belongs to the learner here. `mirror`: a copy
 * of what a computer shows. It is not a lesson of this phone and never syncs.
 */
export type Origin = "local" | "synced" | "mirror";

/** The record fields that have their own column. Other fields go to `extra_json`. */
export const RECORD_FIELDS: ReadonlySet<string> = new Set([
	"id",
	"title",
	"kind",
	"createdAt",
	"updatedAt",
	"version",
	"messages",
	"imageSnapshots",
	"settings",
	"tree",
	"turns",
	"extractions",
	"sideChats",
]);

export const CHAT_ID = /^[A-Za-z0-9_-]+$/;

/** What a sync needs of a version and a `ChatRecord` does not have. */
export interface VersionInfo {
	origin: Origin;
	/** The lesson that this row is a version of. */
	family: string;
	/** The place in the family. The first version has the id of the family. */
	seq: number;
	mark: Mark;
	/** The text of the name is the title of the record. */
	name: Omit<Numbered<string>, "value">;
	folder: Numbered<string | null>;
}

export interface ChatRow {
	id: string;
	title: string;
	kind: string | null;
	created_at: string;
	updated_at: string;
	version: number | null;
	settings_json: string | null;
	tree_json: string | null;
	turns_json: string | null;
	extractions_json: string | null;
	side_chats_json: string | null;
	extra_json: string | null;
	origin: Origin;
	family_id: string | null;
	version_seq: number;
	carrier: string | null;
	relayed: number;
	name_change: number;
	name_by: "computer" | "phone";
	folder_id: string | null;
	folder_change: number;
	folder_by: "computer" | "phone";
}

interface ImageRow {
	snapshot_id: string;
	mime_type: ImageSnapshot["mimeType"];
	width: number;
	height: number;
	carrier: string | null;
	relayed: number;
}

/** The columns of a mark as the mark of the sync rules. */
export const markOfRow = (row: { carrier: string | null; relayed: number }): Mark => ({
	...(row.carrier === null ? {} : { carrier: row.carrier }),
	...(Number(row.relayed) === 1 ? { relayed: true as const } : {}),
});
/** The values of the columns `carrier` and `relayed`. */
export const markColumns = ({ carrier, relayed }: Mark): [string | null, number] => [
	carrier ?? null,
	relayed ? 1 : 0,
];

export const infoOfRow = (row: ChatRow): VersionInfo => ({
	origin: row.origin,
	family: row.family_id ?? row.id,
	seq: Number(row.version_seq),
	mark: markOfRow(row),
	name: { change: Number(row.name_change), by: row.name_by },
	folder: { value: row.folder_id, change: Number(row.folder_change), by: row.folder_by },
});

type LessonRow = Pick<ChatRow, "id" | "title" | "kind" | "tree_json" | "family_id" | "version">;

/** A version that is alone in its family, with no name or folder of a known time. */
export const newInfo = (id: string, origin: Origin): VersionInfo => ({
	origin,
	family: id,
	seq: 0,
	mark: {},
	name: { change: 0, by: "phone" },
	folder: { value: null, change: 0, by: "phone" },
});

function parseOr<T>(json: string | null): T | undefined {
	return json === null ? undefined : (JSON.parse(json) as T);
}
export const jsonOrNull = (value: unknown): string | null =>
	value === undefined ? null : JSON.stringify(value);

/**
 * The session list row of a record, the same as the desktop's `listChats`:
 * the record without its large parts, plus the folds. Null when a fold
 * throws (the desktop drops such a record from the list).
 */
export function summaryOf(record: ChatRecord): ChatSummary | null {
	const {
		messages,
		tree: _tree,
		turns: _turns,
		extractions: _extractions,
		imageSnapshots: _images,
		sideChats: _sideChats,
		...rest
	} = record;
	try {
		return {
			...rest,
			kind: rest.kind ?? "teach",
			messageCount: messages.length,
			phase: phaseAt3Lh(messages),
			pendingQuestion: danglingQuestionOf(messages) !== null,
			pendingProblem: activeProblemOf(messages) !== null,
			problemCount: problemCountOf(messages),
		};
	} catch {
		return null;
	}
}

/** A snapshot id is a file name: only a SHA-256 of the bytes, with a known type. */
export function isValidImage(snapshotId: string, image: ImageSnapshot): boolean {
	return (
		isImageId(snapshotId) &&
		(image?.mimeType === "image/png" || image?.mimeType === "image/jpeg") &&
		typeof image.data === "string" &&
		sha256OfBase64(image.data) === snapshotId
	);
}

export type ChatRows = ReturnType<typeof createChatRows>;

export function createChatRows(db: SqlDatabase, files: ImageFiles, pictures: Pictures) {
	const rowOf = (id: string): ChatRow | null =>
		CHAT_ID.test(id) ? db.first<ChatRow>("SELECT * FROM chats WHERE id = ?", id) : null;

	const messageRows = (id: string) =>
		db.all<{ id: string; json: string }>(
			"SELECT id, json FROM messages WHERE chat_id = ? ORDER BY seq",
			id,
		);
	/** The message as the app reads it. Only a picture that came in a sync has a `sha256`. */
	const withBytes = (json: string): LhMessage => {
		const message = JSON.parse(json) as LhMessage;
		return json.includes('"sha256"')
			? syncRules().attachImages(message, (id) => pictures.read(id))
			: message;
	};

	const imageRows = (id: string): ImageRow[] =>
		db.all<ImageRow>("SELECT * FROM image_snapshots WHERE chat_id = ? ORDER BY rowid", id);
	function imagesOf(id: string): ChatRecord["imageSnapshots"] {
		const out: Record<string, ImageSnapshot> = {};
		for (const { snapshot_id, mime_type, width, height } of imageRows(id)) {
			// A row whose file is gone reads as absent (error state: missing image file).
			const data = files.read(imageFileName(snapshot_id, mime_type));
			if (data === null) continue;
			out[snapshot_id] = {
				mimeType: mime_type,
				data,
				width: Number(width),
				height: Number(height),
			};
		}
		return Object.keys(out).length > 0 ? out : undefined;
	}
	/** The pictures for a sync: with their marks, and without their bytes. */
	function wireImagesOf(id: string): ChatRecord["imageSnapshots"] {
		const rows = imageRows(id);
		if (rows.length === 0) return undefined;
		return Object.fromEntries(
			rows.map((row) => [
				row.snapshot_id,
				{
					mimeType: row.mime_type,
					data: "",
					width: Number(row.width),
					height: Number(row.height),
					...markOfRow(row),
				},
			]),
		);
	}

	/** The title and the plan of a lesson, with no messages. Null for a lesson of a newer app. */
	function lessonRowOf(id: string): DueLesson | null {
		const row = db.first<LessonRow>(
			"SELECT id, title, kind, tree_json, family_id, version FROM chats WHERE id = ?",
			id,
		);
		if (!row || isNewer(row)) return null;
		return {
			id: row.id,
			title: row.title,
			kind: (row.kind ?? undefined) as DueLesson["kind"],
			tree: parseOr(row.tree_json),
			conflictOf: row.family_id ?? undefined,
		};
	}

	const isNewer = (row: Pick<ChatRow, "version">): boolean =>
		Number(row.version ?? 0) > CURRENT_CHAT_VERSION;

	/**
	 * The record of a row, or null when a newer app wrote it. `sync` gives it as
	 * the sync rules need it: no bytes of a picture, and the marks of the pictures.
	 */
	function recordOf(row: ChatRow, use: "app" | "sync" = "app"): ChatRecord | null {
		if (isNewer(row)) return null;
		const bytes = use === "app" && row.origin !== "mirror";
		const record: ChatRecord = {
			...(parseOr<Record<string, unknown>>(row.extra_json) ?? {}),
			id: row.id,
			title: row.title,
			createdAt: row.created_at,
			updatedAt: row.updated_at,
			messages: messageRows(row.id).map(({ json }) =>
				bytes ? withBytes(json) : (JSON.parse(json) as LhMessage),
			),
		};
		const fields: Partial<ChatRecord> = {
			imageSnapshots: use === "app" ? imagesOf(row.id) : wireImagesOf(row.id),
			kind: (row.kind ?? undefined) as ChatRecord["kind"],
			conflictOf: row.family_id ?? undefined,
			settings: parseOr(row.settings_json),
			tree: parseOr(row.tree_json),
			turns: parseOr(row.turns_json),
			extractions: parseOr(row.extractions_json),
			sideChats: parseOr(row.side_chats_json),
			version: row.version === null ? undefined : Number(row.version),
		};
		for (const [key, value] of Object.entries(fields))
			if (value !== undefined) (record as unknown as Record<string, unknown>)[key] = value;
		return record;
	}

	/**
	 * The messages of a lesson for a count, with no bytes of a picture. A broken
	 * message stays out, so never save what this gives. Null when a newer app wrote it.
	 */
	function countedOf(row: ChatRow): StudyChat | null {
		if (isNewer(row)) return null;
		return {
			id: row.id,
			...(row.kind === null ? {} : { kind: row.kind as ChatRecord["kind"] }),
			...(row.family_id === null ? {} : { conflictOf: row.family_id }),
			messages: messageRows(row.id).flatMap(
				({ json }) => savedOrNull<LhMessage>(json, isMessage) ?? [],
			),
		};
	}

	/** Writes the record row (not the messages, not the images). */
	function writeRow(record: ChatRecord, info: VersionInfo): void {
		const extra: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(record)) {
			if (!RECORD_FIELDS.has(key) && !(key === "conflictOf" && value === info.family))
				extra[key] = value;
		}
		const sideChats = jsonOrNull(record.sideChats);
		const values = {
			id: record.id,
			title: record.title,
			kind: record.kind ?? null,
			created_at: record.createdAt,
			updated_at: record.updatedAt,
			version: record.version ?? null,
			settings_json: jsonOrNull(record.settings),
			tree_json: jsonOrNull(record.tree),
			turns_json: jsonOrNull(record.turns),
			extractions_json: jsonOrNull(record.extractions),
			side_chats_json: sideChats && cleanSideChatText(sideChats),
			extra_json: Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
			origin: info.origin,
			family_id: info.family === record.id ? null : info.family,
			version_seq: info.seq,
			carrier: markColumns(info.mark)[0],
			relayed: markColumns(info.mark)[1],
			name_change: info.name.change,
			name_by: info.name.by,
			folder_id: info.folder.value,
			folder_change: info.folder.change,
			folder_by: info.folder.by,
		} satisfies ChatRow;
		const columns = Object.keys(values);
		db.run(
			`INSERT INTO chats (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})
			 ON CONFLICT (id) DO UPDATE SET ${columns.map((c) => `${c} = excluded.${c}`).join(", ")}`,
			...Object.values(values),
		);
	}

	/** Rewrites the message rows from the first message that changed. */
	function writeMessages(id: string, messages: readonly LhMessage[]): void {
		const stored = messageRows(id);
		// The app gives a picture back with its bytes. The row of an equal message keeps only the id.
		const short = new Map<string, string>();
		for (const { json } of stored)
			if (json.includes('"sha256"')) short.set(JSON.stringify(withBytes(json)), json);
		const next = messages.map((m) => {
			const json = JSON.stringify(m);
			return short.get(json) ?? cleanMessageText(m.role, json);
		});
		let first = 0;
		while (first < stored.length && first < next.length && stored[first]!.json === next[first])
			first++;
		if (first === stored.length && first === next.length) return;
		db.run("DELETE FROM messages WHERE chat_id = ? AND seq >= ?", id, first);
		for (let seq = first; seq < next.length; seq++) {
			const message = messages[seq]!;
			db.run(
				"INSERT INTO messages (chat_id, seq, id, role, json) VALUES (?, ?, ?, ?, ?)",
				id,
				seq,
				message.id,
				message.role,
				next[seq]!,
			);
		}
	}

	/** The row of a picture. The bytes can arrive later. */
	function writeImageRow(id: string, snapshotId: string, image: ImageSnapshot & Mark): void {
		db.run(
			`INSERT OR IGNORE INTO image_snapshots (chat_id, snapshot_id, mime_type, width, height, carrier, relayed)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
			id,
			snapshotId,
			image.mimeType,
			image.width,
			image.height,
			...markColumns(image),
		);
	}
	function writeImage(id: string, snapshotId: string, image: ImageSnapshot): void {
		if (!isValidImage(snapshotId, image)) throw new Error("Invalid image snapshot identity");
		// The file first: a crash after it leaves a file with no row, never a row with no file.
		files.write(imageFileName(snapshotId, image.mimeType), image.data);
		writeImageRow(id, snapshotId, image);
	}

	function writeListRow(summary: ChatSummary, origin: Origin): void {
		db.run(
			`INSERT INTO chat_summaries (chat_id, updated_at, json, origin) VALUES (?, ?, ?, ?)
			 ON CONFLICT (chat_id) DO UPDATE SET
			   updated_at = excluded.updated_at, json = excluded.json, origin = excluded.origin`,
			summary.id,
			summary.updatedAt,
			JSON.stringify(summary),
			origin,
		);
	}
	function writeSummary(record: ChatRecord, origin: Origin): void {
		const summary = summaryOf(record);
		if (summary) writeListRow(summary, origin);
		else db.run("DELETE FROM chat_summaries WHERE chat_id = ?", record.id);
	}

	/** The ids of all pictures that a row uses. */
	const picturesOf = (id: string): string[] => [
		...imageRows(id).map((row) => row.snapshot_id),
		...db
			.all<{ json: string }>(
				"SELECT json FROM messages WHERE chat_id = ? AND instr(json, '\"sha256\"') > 0",
				id,
			)
			.flatMap(({ json }) => pictures.idsIn(json)),
	];
	/** Removes a row with its messages. The caller takes care of the picture files. */
	function dropRow(id: string): boolean {
		const removed = db.run("DELETE FROM chats WHERE id = ?", id).changes > 0;
		const listed = db.run("DELETE FROM chat_summaries WHERE chat_id = ?", id).changes > 0;
		return removed || listed;
	}
	/** Removes a row with its messages. A picture file goes only when nothing uses it any more. */
	function removeRow(id: string): boolean {
		pictures.removeUnused(picturesOf(id));
		return dropRow(id);
	}

	return {
		rowOf,
		lessonRowOf,
		recordOf,
		countedOf,
		writeRow,
		writeMessages,
		writeImageRow,
		writeImage,
		writeListRow,
		writeSummary,
		dropRow,
		removeRow,
	};
}
