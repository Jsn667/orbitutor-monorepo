/**
 * The rows of a lesson family (ADR 0005): the versions, the Trash, the delete
 * records and the other texts. `family-store.ts` calls the rules, and this file
 * loads and saves what they need.
 */
import type { DeleteRecord, OtherText, SyncFamily, SyncVersion } from "@orbitutor/core/sync/index";

import { CURRENT_CHAT_VERSION, type ChatRecord, type LhMessage } from "@/lib/shared";

import { infoOfRow, jsonOrNull, type ChatRow, type ChatRows } from "./chat-rows";
import type { Pictures } from "./pictures";
import { BrokenRowError, isRecord, saved } from "./saved-json";
import type { SqlDatabase } from "./sql";
import { syncRules } from "./sync-rules";

interface TrashRow {
	key: string;
	days_left: number | null;
	settings_json: string | null;
	extra_json: string | null;
	json: string;
}

/** Where a version was before a save: a lesson record, or an entry in the Trash. */
interface Source {
	/** The id that its jobs have. */
	jobsId: string;
	version: SyncVersion;
	settings?: ChatRecord["settings"];
	/** The fields that no rule knows. */
	extra?: Record<string, unknown>;
}

export interface Loaded {
	family: SyncFamily;
	sources: Source[];
	recordIds: string[];
}
/** `unreadable`: a row is broken. `newer`: a newer version of the app wrote it. */
export type FoundFamily =
	{ state: "ok" | "missing"; loaded: Loaded } | { state: "unreadable" | "newer" };

const TRASH_PREFIX = "trash_";
/** The jobs of a version in the Trash have this id in place of a lesson. They come back with a restore. */
export const trashJobsId = (key: string): string => TRASH_PREFIX + key;
export const isTrashId = (chatId: string): boolean => chatId.startsWith(TRASH_PREFIX);

export const isEmpty = ({ versions, trash, deletes, otherTexts }: SyncFamily): boolean =>
	versions.length + trash.length + deletes.length + otherTexts.length === 0;

const isMessage = (value: unknown): boolean =>
	isRecord(value) && typeof value.id === "string" && typeof value.role === "string";
/** The parts of a lesson that the rules go through. */
const isLesson = ({ messages, turns, extractions, sideChats }: Record<string, unknown>): boolean =>
	Array.isArray(messages) &&
	messages.every(isMessage) &&
	[turns, extractions, sideChats].every((list) => list == null || Array.isArray(list));
const isTrashedVersion = (value: Record<string, unknown>): boolean =>
	isLesson(value) && isRecord(value.name) && isRecord(value.folder);
const isDeleteRecord = ({ messageIds, heldIds }: Record<string, unknown>): boolean =>
	Array.isArray(messageIds) && Array.isArray(heldIds);
const isOtherText = ({ message }: Record<string, unknown>): boolean => isMessage(message);

const comparedIds = (messages: readonly LhMessage[]): LhMessage[] =>
	messages.filter((m) => !(m.role === "custom" && m.customType === "compaction"));

/** True when `next` has all messages of `before` at its start, without the machine entries at the end. */
function continues(next: SyncVersion, before: SyncVersion): boolean {
	const [a, b] = [comparedIds(before.messages), comparedIds(next.messages)];
	let same = 0;
	while (same < a.length && same < b.length && a[same]!.id === b[same]!.id) same++;
	if (same === a.length) return true;
	const { trashKey } = syncRules();
	return trashKey({ messages: a.slice(0, same) }) === trashKey({ messages: a });
}

export type FamilyRows = ReturnType<typeof createFamilyRows>;

export function createFamilyRows(db: SqlDatabase, rows: ChatRows, pictures: Pictures) {
	const liveRows = (id: string): ChatRow[] =>
		db.all<ChatRow>(
			`SELECT * FROM chats WHERE (family_id = ? OR (id = ? AND family_id IS NULL))
			 AND origin <> 'mirror' ORDER BY version_seq, rowid`,
			id,
			id,
		);
	const trashRows = (id: string): TrashRow[] =>
		db.all<TrashRow>("SELECT * FROM lesson_trash WHERE family_id = ? ORDER BY seq", id);
	const textsOf = (table: "delete_records" | "other_texts", id: string): string[] =>
		db
			.all<{ json: string }>(`SELECT json FROM ${table} WHERE family_id = ? ORDER BY seq`, id)
			.map(({ json }) => json);
	const deletesOf = (id: string): DeleteRecord[] =>
		textsOf("delete_records", id).map((json) => saved<DeleteRecord>(json, isDeleteRecord));

	function versionOfRow(row: ChatRow, record: ChatRecord): SyncVersion {
		const { name, folder, mark } = infoOfRow(row);
		return syncRules().versionOfRecord(record, { ...name, value: row.title }, folder, mark);
	}

	/** Null when a newer version of the app wrote a version. It throws when a row is broken. */
	function read(id: string): Loaded | null {
		const sources: Source[] = [];
		const recordIds: string[] = [];
		const family = syncRules().newFamily(id);
		const extraOf = (json: string | null) => (json === null ? undefined : saved<object>(json));
		for (const row of liveRows(id)) {
			const record = rows.recordOf(row, "sync");
			if (!record) return null;
			if (!isLesson(record as unknown as Record<string, unknown>)) throw new BrokenRowError();
			const version = versionOfRow(row, record);
			family.versions.push(version);
			recordIds.push(row.id);
			sources.push({
				jobsId: row.id,
				version,
				settings: record.settings,
				extra: extraOf(row.extra_json) as Source["extra"],
			});
		}
		for (const row of trashRows(id)) {
			const version = saved<SyncVersion>(row.json, isTrashedVersion);
			family.trash.push({
				version,
				daysLeft: row.days_left === null ? null : Number(row.days_left),
			});
			sources.push({
				jobsId: trashJobsId(row.key),
				version,
				settings: extraOf(row.settings_json),
				extra: extraOf(row.extra_json) as Source["extra"],
			});
		}
		family.deletes = deletesOf(id);
		family.otherTexts = textsOf("other_texts", id).map((json) =>
			saved<OtherText>(json, isOtherText),
		);
		return { family, sources, recordIds };
	}

	/** Only a broken row makes a family unreadable. Another fault, for example of the disk, is thrown. */
	function load(id: string): FoundFamily {
		try {
			const loaded = read(id);
			if (!loaded) return { state: "newer" };
			return { state: isEmpty(loaded.family) ? "missing" : "ok", loaded };
		} catch (error) {
			if (error instanceof BrokenRowError || error instanceof SyntaxError)
				return { state: "unreadable" };
			throw error;
		}
	}

	/** The families that this phone never had. The merge has one limit for all their delete records. */
	function* strangeFamilies(): Generator<SyncFamily> {
		const found = db.all<{ id: string }>(
			`SELECT DISTINCT family_id AS id FROM delete_records
			 WHERE family_id NOT IN (SELECT COALESCE(family_id, id) FROM chats WHERE origin <> 'mirror')
			 AND family_id NOT IN (SELECT family_id FROM lesson_trash)`,
		);
		for (const { id } of found) {
			let deletes: DeleteRecord[];
			try {
				deletes = deletesOf(id);
			} catch (error) {
				// The limit does not count a broken record. It must not stop another lesson.
				if (error instanceof BrokenRowError) continue;
				throw error;
			}
			yield { ...syncRules().newFamily(id), deletes };
		}
	}

	function replaceRows(table: "delete_records" | "other_texts", id: string, items: object[]): void {
		db.run(`DELETE FROM ${table} WHERE family_id = ?`, id);
		items.forEach((item, seq) =>
			db.run(
				`INSERT INTO ${table} (family_id, seq, json) VALUES (?, ?, ?)`,
				id,
				seq,
				JSON.stringify(item),
			),
		);
	}

	/** The jobs follow their version, also when two versions change their record ids. */
	function moveJobs(moves: ReadonlyMap<string, string>): void {
		const changed = [...moves].filter(([from, to]) => from !== to);
		const move = (from: string, to: string) =>
			db.run(
				`UPDATE jobs SET chat_id = ?, json = CASE WHEN json_valid(json)
				 THEN json_set(json, '$.chatId', ?) ELSE json END WHERE chat_id = ?`,
				to,
				to,
				from,
			);
		changed.forEach(([from], i) => move(from, `moving_${i}`));
		changed.forEach(([, to], i) => move(`moving_${i}`, to));
	}

	function writeVersion(
		recordId: string,
		family: SyncFamily,
		seq: number,
		version: SyncVersion,
		source: Source | undefined,
	): void {
		const { name, folder, carrier, relayed, ...content } = version;
		const record = {
			...source?.extra,
			...content,
			id: recordId,
			title: name.value,
			version: CURRENT_CHAT_VERSION,
			...(source?.settings ? { settings: source.settings } : {}),
		} as ChatRecord;
		// An empty list and a missing one are the same lesson. The app writes no empty one.
		for (const key of ["turns", "extractions", "sideChats"] as const)
			if (record[key]?.length === 0) delete record[key];
		const origin = carrier === undefined ? "local" : "synced";
		const mark = { ...(carrier === undefined ? {} : { carrier }), ...(relayed ? { relayed } : {}) };
		rows.writeRow(record, { origin, family: family.id, seq, mark, name, folder });
		rows.writeMessages(recordId, version.messages);
		db.run("DELETE FROM image_snapshots WHERE chat_id = ?", recordId);
		for (const [imageId, image] of Object.entries(version.imageSnapshots ?? {}))
			rows.writeImageRow(recordId, imageId, image);
		const conflictOf = family.id === recordId ? {} : { conflictOf: family.id };
		rows.writeSummary({ ...record, ...conflictOf }, origin);
	}

	/** The pictures that only the family before the save had. */
	function picturesGone(before: SyncFamily, next: SyncFamily): string[] {
		// A rule gives a version that it does not change back as the same object.
		const found = new Map<object, string[]>();
		const idsOf = (texts: object, images: object = {}): string[] => {
			let ids = found.get(texts);
			if (!ids) found.set(texts, (ids = pictures.idsIn(JSON.stringify(texts))));
			return [...Object.keys(images), ...ids];
		};
		const all = ({ versions, trash, otherTexts }: SyncFamily): string[] => [
			...[...versions, ...trash.map(({ version }) => version)].flatMap((version) =>
				idsOf(version.messages, version.imageSnapshots),
			),
			...otherTexts.flatMap(({ message }) => idsOf(message)),
		];
		const ids = all(before);
		if (ids.length === 0) return [];
		const kept = new Set(all(next));
		return ids.filter((id) => !kept.has(id));
	}

	/** Saves all of a family. The settings, the unknown fields and the jobs follow their version. */
	function write(next: SyncFamily, before: Loaded): void {
		const { recordsOf, trashKey } = syncRules();
		const records = recordsOf(next);
		const { sources } = before;
		const moves = new Map<string, string>();
		/** The version that this one continues. The same record comes first. */
		const sourceOf = (version: SyncVersion, jobsId: string): Source | undefined => {
			const found = sources.filter((source) => continues(version, source.version));
			for (const source of found) if (!moves.has(source.jobsId)) moves.set(source.jobsId, jobsId);
			return found.find((source) => source.jobsId === jobsId) ?? found[0];
		};

		const lessons = records.map(({ recordId, version }) => ({
			recordId,
			version,
			source: sourceOf(version, recordId),
		}));
		const trashed = next.trash.map(({ version, daysLeft }) => {
			const key = trashKey(version);
			return { key, version, daysLeft, source: sourceOf(version, trashJobsId(key)) };
		});

		db.run("DELETE FROM lesson_trash WHERE family_id = ?", next.id);
		trashed.forEach(({ key, version, daysLeft, source }, seq) =>
			db.run(
				`INSERT INTO lesson_trash (family_id, seq, key, days_left, settings_json, extra_json, json)
				 VALUES (?, ?, ?, ?, ?, ?, ?)`,
				next.id,
				seq,
				key,
				daysLeft,
				jsonOrNull(source?.settings),
				jsonOrNull(source?.extra),
				JSON.stringify(version),
			),
		);
		lessons.forEach(({ recordId, version, source }, seq) =>
			writeVersion(recordId, next, seq, version, source),
		);
		const kept = new Set(records.map(({ recordId }) => recordId));
		for (const recordId of before.recordIds) if (!kept.has(recordId)) rows.dropRow(recordId);
		moveJobs(moves);
		replaceRows("delete_records", next.id, next.deletes);
		replaceRows("other_texts", next.id, next.otherTexts);
		pictures.removeUnused(picturesGone(before.family, next));
	}

	return { liveRows, load, strangeFamilies, write };
}
