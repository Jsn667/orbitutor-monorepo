/**
 * ChatStore — the hosted Postgres adapter (WS2a). Same semantics as the fs
 * adapter (src/store/chats.ts): one whole record per chat, written whole on
 * every mutation, the same events, the same version guard.
 *
 * Reads are served from memory: each chat is kept as the exact JSON text the
 * fs adapter would have written (compact instead of tab-indented), and every
 * read parses a fresh copy, so callers may mutate what they get, as with fs.
 *
 * Persistence (one ordered queue write per mutation): an upsert of the
 * `chats` row whose `record` (type json, kept verbatim) is the record with
 * every inline base64 image moved to the blob store (./inline-images.ts), plus
 * the chat's `chat_images` rows (one per referenced image). Image bytes are
 * uploaded as soon as the mutation happens; the queue write awaits the upload
 * before the row that refers to it is written.
 *
 * Loading fetches every referenced blob (`hydrate`), because getChat is
 * synchronous and returns the bytes. A chat whose blob is missing reads as
 * unreadable (getChat null, absent from the list), like a corrupt fs file.
 */
import type pg from "pg";
import { emit } from "@orbitutor/core/events";
import { copyPracticeSource } from "@orbitutor/core/practice-source";
import { hideKeysInErrors } from "@orbitutor/core/provider-error-text";
import type { ChatStore } from "@orbitutor/core/ports";
import { lessonOf, type DueLesson } from "@orbitutor/core/practice-due";
import type { ChatRecord, ChatSummary, SideChatThread } from "@orbitutor/core/contracts";
import { CURRENT_CHAT_VERSION } from "@orbitutor/core/contracts";
import { assertImageSnapshotIdentity, chatSummaryOf } from "@orbitutor/server/store/chats.ts";
import type { Stores } from "../active-stores.ts";
import type { AdapterContext, BlobPort, PgAdapterModule } from "./types.ts";
import { externalizeImages, internalizeImages, MissingImageBlobError, referencedImageKeys, type ImageRef } from "./inline-images.ts";

export interface ChatRow {
	id: string;
	/** The persisted record text (images externalized). */
	record: string;
}

export interface ChatSnapshot {
	rows: ChatRow[];
	/** Blob key → base64, filled by `hydrate`. */
	images: Map<string, string>;
}

/** Image uploads shared by every adapter of one user: content-addressed keys
 * are uploaded once. */
export interface ImageUploads {
	ensure(ref: ImageRef): Promise<void>;
}

export function createImageUploads(blobs: BlobPort, present: Iterable<string> = []): ImageUploads {
	const known = new Map<string, Promise<void>>();
	for (const key of present) known.set(key, Promise.resolve());
	return {
		ensure(ref) {
			let upload = known.get(ref.key);
			if (!upload) {
				upload = blobs.put(ref.key, Buffer.from(ref.base64, "base64"), ref.mimeType);
				// The queue write awaits this promise; a failure kills the queue there.
				// Forget failed uploads so nothing else treats the key as present.
				upload.catch(() => { if (known.get(ref.key) === upload) known.delete(ref.key); });
				known.set(ref.key, upload);
			}
			return upload;
		},
	};
}

const isoOrNull = (value: unknown): string | null => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null);

/** The queue write that persists one chat's full text (exported for import
 * tooling and tests). */
export function chatUpsert(userId: string, text: string, uploads: ImageUploads): (client: pg.PoolClient) => Promise<void> {
	const record = JSON.parse(text) as ChatRecord;
	const persisted = externalizeImages(text);
	const pendingUploads = persisted.refs.map((ref) => uploads.ensure(ref));
	// Attach a handler now: the write may run after an upload rejects.
	for (const upload of pendingUploads) upload.catch(() => {});
	const values = [userId, record.id, record.kind ?? "teach", record.title, persisted.text, isoOrNull(record.createdAt), isoOrNull(record.updatedAt)];
	return async (client) => {
		await Promise.all(pendingUploads);
		await client.query(
			`INSERT INTO chats (user_id, id, kind, title, record, created_at, updated_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7)
			 ON CONFLICT (user_id, id) DO UPDATE SET kind = EXCLUDED.kind, title = EXCLUDED.title, record = EXCLUDED.record,
			   created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at`,
			values,
		);
		const shas = persisted.refs.map((ref) => ref.sha256);
		await client.query("DELETE FROM chat_images WHERE user_id = $1 AND chat_id = $2 AND NOT (snapshot_id = ANY($3::text[]))", [userId, record.id, shas]);
		if (persisted.refs.length > 0) {
			await client.query(
				`INSERT INTO chat_images (user_id, chat_id, snapshot_id, mime, w, h, r2_key)
				 SELECT $1, $2, s, m, w, h, k FROM unnest($3::text[], $4::text[], $5::int[], $6::int[], $7::text[]) AS t(s, m, w, h, k)
				 ON CONFLICT (user_id, chat_id, snapshot_id) DO NOTHING`,
				[userId, record.id, shas, persisted.refs.map((r) => r.mimeType), persisted.refs.map((r) => r.width), persisted.refs.map((r) => r.height), persisted.refs.map((r) => r.key)],
			);
		}
	};
}

async function load(client: pg.PoolClient, userId: string): Promise<ChatSnapshot> {
	const { rows } = await client.query<ChatRow>("SELECT id, record::text AS record FROM chats WHERE user_id = $1 ORDER BY id", [userId]);
	return { rows, images: new Map() };
}

/** Fetch every image blob the rows refer to (after the read transaction). */
async function hydrate(snapshot: ChatSnapshot, blobs: BlobPort): Promise<ChatSnapshot> {
	const keys = new Set<string>();
	for (const row of snapshot.rows) for (const key of referencedImageKeys(row.record)) keys.add(key);
	const images = new Map(snapshot.images);
	await Promise.all([...keys].filter((key) => !images.has(key)).map(async (key) => {
		const bytes = await blobs.get(key);
		if (bytes) images.set(key, Buffer.from(bytes).toString("base64"));
	}));
	return { rows: snapshot.rows, images };
}

export function createPgChatStore(snapshot: ChatSnapshot, ctx: AdapterContext, uploads: ImageUploads = createImageUploads(ctx.blobs, snapshot.images.keys())): ChatStore {
	const { userId, queue } = ctx;
	/** id → the record's JSON text, in id order (the fs readdir order). */
	const texts = new Map<string, string>();
	/** Rows that exist in Postgres but cannot be read (missing image blob). */
	const unreadable = new Set<string>();
	const summaries = new Map<string, ChatSummary | null>();
	/** The answers of getLesson, each until its chat changes. */
	const lessons = new Map<string, DueLesson | null>();

	for (const row of snapshot.rows) {
		try {
			texts.set(row.id, internalizeImages(row.record, (key) => snapshot.images.get(key)));
		} catch (error) {
			if (!(error instanceof MissingImageBlobError)) throw error;
			console.error(`[chat ${row.id}] ${error.message}; the chat is unreadable`);
			unreadable.add(row.id);
		}
	}

	function writeChat(record: ChatRecord): void {
		const text = JSON.stringify({ ...record, version: CURRENT_CHAT_VERSION });
		queue.enqueue(chatUpsert(userId, text, uploads));
		texts.set(record.id, text);
		unreadable.delete(record.id);
		summaries.delete(record.id);
		lessons.delete(record.id);
	}

	function getChat(id: string): ChatRecord | null {
		const text = texts.get(id);
		if (text === undefined) return null;
		const parsed = JSON.parse(text) as ChatRecord;
		const v = (parsed as { version?: unknown }).version;
		if (typeof v === "number" && v > CURRENT_CHAT_VERSION) {
			console.error(`[chat ${id}] record stamped with schema version ${v} > ${CURRENT_CHAT_VERSION} — this app build is older; refusing to read it`);
			return null;
		}
		hideKeysInErrors(parsed.messages);
		return parsed;
	}

	function requireChat(id: string): ChatRecord {
		const record = getChat(id);
		if (!record) throw new Error(`Chat not found: ${id}`);
		return record;
	}

	function summaryOf(id: string): ChatSummary | null {
		if (!summaries.has(id)) {
			const record = getChat(id);
			summaries.set(id, record ? chatSummaryOf(record) : null);
		}
		const summary = summaries.get(id);
		return summary ? structuredClone(summary) : null;
	}

	return {
		createChat(title, kind, practiceSource) {
			const now = new Date().toISOString();
			const record: ChatRecord = {
				id: `chat_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
				title: title.trim() || "Untitled session",
				createdAt: now,
				updatedAt: now,
				messages: [],
				...(kind === "practice" ? { kind: "practice" as const } : {}),
				...(kind === "practice" && practiceSource ? { practiceSource: copyPracticeSource(practiceSource) } : {}),
			};
			writeChat(record);
			emit("chats-changed", {});
			return { ...record, version: CURRENT_CHAT_VERSION };
		},
		getChat,
		getLesson(id) {
			if (!texts.has(id)) return null;
			if (!lessons.has(id)) {
				const record = getChat(id);
				lessons.set(id, record && lessonOf(record));
			}
			return lessons.get(id) ?? null;
		},
		listChats() {
			return [...texts.keys()].sort()
				.map(summaryOf)
				.filter((s): s is ChatSummary => s !== null)
				.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
		},
		saveMessages(id, messages) {
			const record = requireChat(id);
			record.messages = messages;
			record.updatedAt = new Date().toISOString();
			writeChat(record);
		},
		saveImageSnapshot(id, snapshotId, image) {
			assertImageSnapshotIdentity(snapshotId, image);
			const record = requireChat(id);
			if (record.imageSnapshots?.[snapshotId]) return;
			record.imageSnapshots = { ...record.imageSnapshots, [snapshotId]: {
				mimeType: image.mimeType, data: image.data, width: image.width, height: image.height,
			} };
			writeChat(record);
		},
		saveTree(id, tree) {
			const record = requireChat(id);
			record.tree = tree;
			writeChat(record);
		},
		appendTurnUsage(id, entry) {
			const record = requireChat(id);
			record.turns = record.turns?.some((t) => t.id === entry.id) ? record.turns : [...(record.turns ?? []), entry];
			writeChat(record);
		},
		appendExtractionUsage(id, entry) {
			const record = requireChat(id);
			record.extractions = record.extractions?.some((r) => r.startedAt === entry.startedAt)
				? record.extractions
				: [...(record.extractions ?? []), entry];
			writeChat(record);
		},
		saveSettings(id, settings) {
			const record = requireChat(id);
			record.settings = settings;
			writeChat(record);
		},
		renameChat(id, title) {
			const record = requireChat(id);
			record.title = title.trim() || "Untitled session";
			writeChat(record);
			emit("chats-changed", {});
			return record;
		},
		deleteChat(id) {
			if (!texts.has(id) && !unreadable.has(id)) return false;
			queue.enqueue(async (client) => {
				await client.query("DELETE FROM chats WHERE user_id = $1 AND id = $2", [userId, id]);
			});
			texts.delete(id);
			unreadable.delete(id);
			summaries.delete(id);
			lessons.delete(id);
			emit("chats-changed", {});
			return true;
		},
		updateSideChats(id: string, update: (threads: SideChatThread[]) => SideChatThread[]) {
			const record = getChat(id);
			if (!record) return null;
			const next = update(record.sideChats ?? []);
			if (next.length > 0) record.sideChats = next;
			else delete record.sideChats;
			writeChat(record);
			return next;
		},
	};
}

export const pgChatModule: Required<PgAdapterModule<Pick<Stores, "chatStore">, ChatSnapshot>> = {
	load,
	hydrate,
	create(snapshot, ctx) {
		return { chatStore: createPgChatStore(snapshot, ctx) };
	},
};
