/**
 * The lesson families of the two-way sync (ADR 0005): the versions, the Trash,
 * the delete records and the other texts of a lesson, in one transaction.
 *
 * The rules are in `packages/core/src/sync/`. This file only loads a family,
 * calls a rule and saves the result. A copy that the mirror made is not a part
 * of a family.
 */
import type { ChatDeleteMode } from "@orbitutor/core/graph-deletion";
import type {
	DeleteRecord,
	LeftTrash,
	MergeResult,
	OtherText,
	RefusalCode,
	SyncFamily,
	SyncVersion,
	WireFamily,
} from "@orbitutor/core/sync/index";

import { CURRENT_CHAT_VERSION, type ChatRecord, type LhMessage } from "@/lib/shared";

import { infoOfRow, jsonOrNull, type ChatRow, type ChatRows } from "./chat-rows";
import type { OutboxWriter } from "./outbox";
import type { Pictures } from "./pictures";
import type { SqlDatabase } from "./sql";
import { phoneClock, syncRules } from "./sync-rules";

/** One family with its Trash. A larger one takes no new version from another device (ADR 0005, section 9). */
export const FAMILY_BYTES = 200 * 1024 * 1024;

/** `newer`: a newer version of the app wrote it. The sync changes only a family with the state `ok`. */
export type FamilyRead =
	{ state: "ok"; family: SyncFamily } | { state: "missing" | "unreadable" | "newer" };

export type FamilyRefusal = RefusalCode | "unreadable" | "newer";
export type ReceivedFamily =
	/** `tooLarge`: the family has no place for the new versions. Its delete records are here. */
	| { ok: true; merged: MergeResult; tooLarge: boolean }
	/** Nothing changed. The code has no text of the learner. */
	| { ok: false; refusal: FamilyRefusal };

/** A version in the Trash, for a list and a notice. */
export interface TrashedLesson {
	family: string;
	/** Give it to `restore` and `startTrashDays`. */
	key: string;
	title: string;
	/** Null: it needs a notice, because a sync deleted it. */
	daysLeft: number | null;
}
/** The exact versions that a notice or a list showed. */
export type TrashKeys = readonly Pick<TrashedLesson, "family" | "key">[];

export interface FamilyStoreDeps {
	db: SqlDatabase;
	rows: ChatRows;
	pictures: Pictures;
	outbox: OutboxWriter;
	now: () => string;
	randomHex: () => string;
	/** Only a test gives another limit. */
	familyBytes?: number;
}
export type FamilyStore = ReturnType<typeof createFamilyStore>;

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

const TRASH_PREFIX = "trash_";
/** The jobs of a version in the Trash have this id in place of a lesson. They come back with a restore. */
const trashJobsId = (key: string): string => TRASH_PREFIX + key;
export const isTrashId = (chatId: string): boolean => chatId.startsWith(TRASH_PREFIX);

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

export function createFamilyStore(deps: FamilyStoreDeps) {
	const { db, rows, pictures, outbox, now, randomHex, familyBytes = FAMILY_BYTES } = deps;

	const liveRows = (id: string): ChatRow[] =>
		db.all<ChatRow>(
			`SELECT * FROM chats WHERE (family_id = ? OR (id = ? AND family_id IS NULL))
			 AND origin <> 'mirror' ORDER BY version_seq, rowid`,
			id,
			id,
		);
	const trashRows = (id: string): TrashRow[] =>
		db.all<TrashRow>("SELECT * FROM lesson_trash WHERE family_id = ? ORDER BY seq", id);
	const jsonRows = <T>(table: "delete_records" | "other_texts", id: string): T[] =>
		db
			.all<{ json: string }>(`SELECT json FROM ${table} WHERE family_id = ? ORDER BY seq`, id)
			.map(({ json }) => JSON.parse(json) as T);

	function versionOfRow(row: ChatRow, record: ChatRecord): SyncVersion {
		const { name, folder, mark } = infoOfRow(row);
		return syncRules().versionOfRecord(record, { ...name, value: row.title }, folder, mark);
	}

	interface Loaded {
		family: SyncFamily;
		sources: Source[];
		recordIds: string[];
	}
	/** Null when a newer version of the app wrote a version. It throws when a text is broken. */
	function load(id: string): Loaded | null {
		const sources: Source[] = [];
		const recordIds: string[] = [];
		const family = syncRules().newFamily(id);
		for (const row of liveRows(id)) {
			const record = rows.recordOf(row, "sync");
			if (!record) return null;
			const version = versionOfRow(row, record);
			family.versions.push(version);
			recordIds.push(row.id);
			sources.push({
				jobsId: row.id,
				version,
				settings: record.settings,
				extra: row.extra_json ? (JSON.parse(row.extra_json) as Record<string, unknown>) : undefined,
			});
		}
		for (const row of trashRows(id)) {
			const version = JSON.parse(row.json) as SyncVersion;
			family.trash.push({
				version,
				daysLeft: row.days_left === null ? null : Number(row.days_left),
			});
			sources.push({
				jobsId: trashJobsId(row.key),
				version,
				settings: row.settings_json ? JSON.parse(row.settings_json) : undefined,
				extra: row.extra_json ? JSON.parse(row.extra_json) : undefined,
			});
		}
		family.deletes = jsonRows<DeleteRecord>("delete_records", id);
		family.otherTexts = jsonRows<OtherText>("other_texts", id);
		return { family, sources, recordIds };
	}

	const isEmpty = ({ versions, trash, deletes, otherTexts }: SyncFamily): boolean =>
		versions.length + trash.length + deletes.length + otherTexts.length === 0;

	function read(id: string): FamilyRead {
		try {
			const loaded = load(id);
			if (!loaded) return { state: "newer" };
			return isEmpty(loaded.family) ? { state: "missing" } : { state: "ok", family: loaded.family };
		} catch (error) {
			if (!(error instanceof SyntaxError)) throw error; // for example a fault of the disk
			return { state: "unreadable" };
		}
	}

	/** Each family of this phone, also one with only delete records. */
	const ids = (): string[] =>
		db
			.all<{ id: string }>(
				`SELECT COALESCE(family_id, id) AS id FROM chats WHERE origin <> 'mirror'
				 UNION SELECT family_id FROM lesson_trash UNION SELECT family_id FROM delete_records ORDER BY 1`,
			)
			.map((row) => row.id);

	/** The families that this phone never had. The merge has one limit for all their delete records. */
	function* strangeFamilies(): Generator<SyncFamily> {
		const found = db.all<{ id: string }>(
			`SELECT DISTINCT family_id AS id FROM delete_records
			 WHERE family_id NOT IN (SELECT COALESCE(family_id, id) FROM chats WHERE origin <> 'mirror')
			 AND family_id NOT IN (SELECT family_id FROM lesson_trash)`,
		);
		for (const { id } of found)
			yield {
				...syncRules().newFamily(id),
				deletes: jsonRows<DeleteRecord>("delete_records", id),
			};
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

	/** Saves all of a family. The settings, the unknown fields and the jobs follow their version. */
	function write(next: SyncFamily, before: Loaded | null): void {
		const { recordsOf, trashKey } = syncRules();
		const records = recordsOf(next);
		const sources = before?.sources ?? [];
		const moves = new Map<string, string>();
		/** The version that this one continues. The same record comes first. */
		const sourceOf = (version: SyncVersion, jobsId: string): Source | undefined => {
			const found = sources.filter((source) => continues(version, source.version));
			for (const source of found) if (!moves.has(source.jobsId)) moves.set(source.jobsId, jobsId);
			return found.find((source) => source.jobsId === jobsId) ?? found[0];
		};
		const imagesBefore = pictures.idsIn(
			trashRows(next.id)
				.map((row) => row.json)
				.join("\n"),
		);
		const snapshotsBefore = before?.family.trash.flatMap(({ version }) =>
			Object.keys(version.imageSnapshots ?? {}),
		);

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
		for (const recordId of before?.recordIds ?? [])
			if (!kept.has(recordId)) rows.removeRow(recordId);
		moveJobs(moves);
		replaceRows("delete_records", next.id, next.deletes);
		replaceRows("other_texts", next.id, next.otherTexts);
		pictures.removeUnused([...imagesBefore, ...(snapshotsBefore ?? [])]);
	}

	/** For a change by the learner. It throws when the family cannot be read. */
	function mustLoad(id: string): Loaded {
		const loaded = load(id);
		if (!loaded || isEmpty(loaded.family)) throw new Error(`Lesson family not found: ${id}`);
		return loaded;
	}

	/** A change by the learner with a rule, for example `moveVersion`: the family waits for the next sync. */
	function change(id: string, rule: (family: SyncFamily) => SyncFamily): void {
		db.transaction(() => {
			const loaded = mustLoad(id);
			const next = rule(loaded.family);
			write(next, loaded);
			outbox.add("chat", id, next.versions.length > 0 ? "put" : "delete");
		});
	}

	/** Versions left the Trash. Their jobs go too. The caller erases the ideas (`eraseAfterTrash`). */
	function leaveTrash(rule: (family: SyncFamily) => LeftTrash): LeftTrash[] {
		const found = db.all<{ id: string }>("SELECT DISTINCT family_id AS id FROM lesson_trash");
		return found.flatMap(({ id }) => {
			let loaded: Loaded | null;
			try {
				loaded = load(id);
			} catch (error) {
				// A broken family keeps its Trash, and it does not stop the others.
				if (error instanceof SyntaxError) return [];
				throw error;
			}
			if (!loaded) return [];
			const result = rule(loaded.family);
			write(result.family, loaded);
			for (const version of result.left)
				db.run("DELETE FROM jobs WHERE chat_id = ?", trashJobsId(syncRules().trashKey(version)));
			return [result];
		});
	}

	const byFamily = (keys: TrashKeys): Map<string, Set<string>> => {
		const out = new Map<string, Set<string>>();
		for (const { family, key } of keys) out.set(family, (out.get(family) ?? new Set()).add(key));
		return out;
	};
	/** Characters, which is near the bytes and much faster to count. */
	const sizeOf = (items: readonly object[]): number =>
		items.reduce((sum, item) => sum + JSON.stringify(item).length, 0);
	/** The size of the versions without their names, folders and times. A known version adds nothing to it. */
	const contentSize = ({ versions, trash }: SyncFamily): number =>
		sizeOf(
			[...versions, ...trash.map((entry) => entry.version)].map(
				({ name: _name, folder: _folder, createdAt: _made, updatedAt: _changed, ...content }) =>
					content,
			),
		);
	/** True when new versions from another device make the family larger than its limit. */
	function isOver(before: SyncFamily, after: SyncFamily): boolean {
		const size = contentSize(after);
		return (
			size + sizeOf([...after.deletes, ...after.otherTexts]) > familyBytes &&
			size > contentSize(before)
		);
	}

	return {
		read,
		ids,
		change,

		/**
		 * Merges what a computer sent. `raw` is the body as it arrived. A bad body, a
		 * bad id and a family that this phone cannot read change nothing.
		 */
		receive(id: string, raw: unknown, arrival: { carrier: string; now: number }): ReceivedFamily {
			const { acceptsFamilyId, mergeFamily, parseFamily, SyncRefusal } = syncRules();
			return db.transaction((): ReceivedFamily => {
				const mine = read(id);
				if (mine.state === "unreadable" || mine.state === "newer")
					return { ok: false, refusal: mine.state };
				if (!acceptsFamilyId(id, () => mine.state === "ok")) return { ok: false, refusal: "id" };
				let received: WireFamily;
				try {
					received = parseFamily(raw, id, "computer");
				} catch (error) {
					if (error instanceof SyncRefusal) return { ok: false, refusal: error.code };
					throw error;
				}
				const loaded = load(id)!;
				const merge = (wire: WireFamily) =>
					mergeFamily(
						id,
						mine.state === "ok" ? loaded.family : null,
						wire,
						{ from: "computer", ...arrival },
						strangeFamilies,
					);
				let merged = merge(received);
				const tooLarge = received.versions.length > 0 && isOver(loaded.family, merged.family);
				if (tooLarge) merged = merge({ ...received, versions: [] });
				if (!isEmpty(merged.family)) write(merged.family, loaded);
				return { ok: true, merged, tooLarge };
			});
		},

		/** The learner deletes one version. It goes to the Trash, and its days start. */
		moveToTrash(recordId: string, mode: ChatDeleteMode): boolean {
			const row = rows.rowOf(recordId);
			if (!row || row.origin === "mirror") return false;
			const { family: id } = infoOfRow(row);
			change(id, (family) => {
				const at = liveRows(id).findIndex((live) => live.id === recordId);
				const deleteId = `del_${Date.parse(now()).toString(36)}_${randomHex()}${randomHex()}`;
				return syncRules().deleteVersion(
					family,
					family.versions[at]!,
					mode,
					deleteId,
					phoneClock(now()),
				);
			});
			return true;
		},

		trash(): TrashedLesson[] {
			return db
				.all<{ family_id: string; key: string; days_left: number | null; title: string | null }>(
					`SELECT family_id, key, days_left, CASE WHEN json_valid(json)
					 THEN json_extract(json, '$.name.value') END AS title FROM lesson_trash ORDER BY rowid DESC`,
				)
				.map((row) => ({
					family: row.family_id,
					key: row.key,
					title: row.title ?? "",
					daysLeft: row.days_left === null ? null : Number(row.days_left),
				}));
		},

		/** The learner selected "OK" on a notice with exactly these versions. */
		startTrashDays(shown: TrashKeys): void {
			db.transaction(() => {
				for (const [id, keys] of byFamily(shown)) {
					const loaded = load(id);
					if (loaded) write(syncRules().startTrashDays(loaded.family, keys), loaded);
				}
			});
		},

		/** The learner restores exactly these versions. */
		restore(shown: TrashKeys): void {
			const { restoreVersion, trashKey } = syncRules();
			db.transaction(() => {
				for (const [id, keys] of byFamily(shown))
					change(id, (family) => {
						let next = family;
						for (const key of keys) {
							const entry = next.trash.find(({ version }) => trashKey(version) === key);
							if (entry) next = restoreVersion(next, entry.version, phoneClock(now()));
						}
						return next;
					});
			});
		},

		leaveTrash,

		/** The family of a lesson record. A copy has the id of its lesson. */
		familyIdOf: (recordId: string): string => rows.rowOf(recordId)?.family_id ?? recordId,

		/** The delete records of a removed computer that moved nothing here have no more effect. */
		removeCarrier(carrier: string): void {
			for (const { family_id, seq, json } of db.all<{
				family_id: string;
				seq: number;
				json: string;
			}>(
				"SELECT family_id, seq, json FROM delete_records WHERE instr(json, ?) > 0",
				JSON.stringify(carrier),
			)) {
				const record = JSON.parse(json) as DeleteRecord;
				if (record.carrier === carrier && !record.cancelled && record.heldIds.length === 0)
					db.run("DELETE FROM delete_records WHERE family_id = ? AND seq = ?", family_id, seq);
			}
		},
	};
}
