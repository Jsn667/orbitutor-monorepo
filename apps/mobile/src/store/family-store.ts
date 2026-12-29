/**
 * The lesson families of the two-way sync (ADR 0005): the versions, the Trash,
 * the delete records and the other texts of a lesson, in one transaction.
 *
 * The rules are in `packages/core/src/sync/`. This file only calls a rule, and
 * `family-rows.ts` loads the family and saves the result. A copy that the mirror made is not a part
 * of a family.
 */
import type { ChatDeleteMode } from "@orbitutor/core/graph-deletion";
import type {
	DeleteRecord,
	LeftTrash,
	MergeResult,
	RefusalCode,
	SyncFamily,
	SyncVersion,
	WireFamily,
} from "@orbitutor/core/sync/index";

import type { LhMessage } from "@/lib/shared";

import { infoOfRow, type ChatRows } from "./chat-rows";
import { createFamilyRows, isDeleteRecord, isEmpty, trashJobsId, type Loaded } from "./family-rows";
import type { OutboxWriter } from "./outbox";
import type { Pictures } from "./pictures";
import { savedOrNull } from "./saved-json";
import type { SqlDatabase } from "./sql";
import { phoneClock, syncRules } from "./sync-rules";

/** One family with its Trash. A larger one takes no new version from another device (ADR 0005, section 9). */
export const FAMILY_BYTES = 200 * 1024 * 1024;

/** `newer`: a newer version of the app wrote it. */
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

/** Why a lesson of the Trash did not change. Its row stays as it is. */
export interface SkippedFamily {
	family: string;
	/** `missing`: it, or a version that the learner selected, is not in the Trash any more. */
	reason: "unreadable" | "newer" | "missing";
}

/** The learner changed one lesson that this app cannot read. Nothing changed. */
export class LessonUnavailableError extends Error {
	constructor(readonly state: SkippedFamily["reason"]) {
		super(`The lesson is ${state}.`);
		this.name = "LessonUnavailableError";
	}
}

/**
 * True when the data of one lesson is the cause. Another error, for example of a
 * full disk, must stop the full step.
 */
const isOfLesson = (error: unknown): boolean => {
	const { name, message } = error as Error;
	return (
		["BrokenRowError", "TypeError", "RangeError", "SyntaxError"].includes(name) ||
		/constraint failed/i.test(message)
	);
};

/** What left the Trash, and the families that stay in it because this app cannot read them. */
export interface TrashStep {
	left: LeftTrash[];
	skipped: SkippedFamily[];
}
/** The rule for the ideas needs only the ids. Without the texts, many large lessons fit in the memory. */
function withoutTexts({ family, left }: LeftTrash): LeftTrash {
	const short = (version: SyncVersion): SyncVersion => ({
		...version,
		messages: version.messages.map(({ id, role }) => ({ id, role }) as LhMessage),
		sideChats: [],
	});
	return {
		family: {
			...family,
			versions: family.versions.map(short),
			trash: family.trash.map((entry) => ({ ...entry, version: short(entry.version) })),
			otherTexts: [],
		},
		left: left.map(short),
	};
}

export function createFamilyStore(deps: FamilyStoreDeps) {
	const { db, rows, pictures, outbox, now, randomHex, familyBytes = FAMILY_BYTES } = deps;

	const { liveRows, load, strangeFamilies, write } = createFamilyRows(db, rows, pictures);

	function read(id: string): FamilyRead {
		const found = load(id);
		return found.state === "ok"
			? { state: "ok", family: found.loaded.family }
			: { state: found.state };
	}

	/** Each family of this phone, also one with only delete records. */
	const ids = (): string[] =>
		db
			.all<{ id: string }>(
				`SELECT COALESCE(family_id, id) AS id FROM chats WHERE origin <> 'mirror'
				 UNION SELECT family_id FROM lesson_trash UNION SELECT family_id FROM delete_records ORDER BY 1`,
			)
			.map((row) => row.id);

	/** A change by the learner with a rule, for example `moveVersion`: the family waits for the next sync. */
	function change(id: string, rule: (family: SyncFamily) => SyncFamily): void {
		db.transaction(() => {
			const found = load(id);
			if (found.state !== "ok") throw new LessonUnavailableError(found.state);
			const next = rule(found.loaded.family);
			write(next, found.loaded);
			outbox.add("chat", id, next.versions.length > 0 ? "put" : "delete");
		});
	}

	/**
	 * Does a step for each family, one at a time. A family that cannot be read
	 * stays as it is. A step can say why it did not do all its work.
	 */
	function forEachFamily(
		ids: Iterable<string>,
		step: (id: string, loaded: Loaded) => SkippedFamily["reason"] | void,
	): SkippedFamily[] {
		const attempt = (id: string): SkippedFamily["reason"] | void => {
			try {
				// A savepoint: a step that stops changes nothing in its family.
				return db.transaction(() => {
					const found = load(id);
					return found.state === "ok" ? step(id, found.loaded) : found.state;
				});
			} catch (error) {
				if (isOfLesson(error)) return "unreadable";
				throw error;
			}
		};
		const skipped: SkippedFamily[] = [];
		for (const id of ids) {
			const reason = attempt(id);
			if (reason) skipped.push({ family: id, reason });
		}
		return skipped;
	}

	/**
	 * Versions of these families leave the Trash. Their jobs go too. The caller
	 * erases the ideas (`eraseAfterTrash`).
	 */
	function leaveTrash(ids: Iterable<string>, rule: (family: SyncFamily) => LeftTrash): TrashStep {
		const left: LeftTrash[] = [];
		const skipped = forEachFamily(ids, (_id, loaded) => {
			const result = rule(loaded.family);
			write(result.family, loaded);
			for (const version of result.left)
				db.run("DELETE FROM jobs WHERE chat_id = ?", trashJobsId(syncRules().trashKey(version)));
			if (result.left.length > 0) left.push(withoutTexts(result));
		});
		return { left, skipped };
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
				const mine = load(id);
				if (!("loaded" in mine)) return { ok: false, refusal: mine.state };
				if (!acceptsFamilyId(id, () => mine.state === "ok")) return { ok: false, refusal: "id" };
				let received: WireFamily;
				try {
					received = parseFamily(raw, id, "computer");
				} catch (error) {
					if (error instanceof SyncRefusal) return { ok: false, refusal: error.code };
					throw error;
				}
				const { loaded } = mine;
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

		/**
		 * The learner selected "OK" on a notice with exactly these versions. It gives
		 * the families that did not change.
		 */
		startTrashDays(shown: TrashKeys): SkippedFamily[] {
			const keysOf = byFamily(shown);
			return db.transaction(() =>
				forEachFamily(keysOf.keys(), (id, loaded) =>
					write(syncRules().startTrashDays(loaded.family, keysOf.get(id)!), loaded),
				),
			);
		},

		/** The learner restores exactly these versions. It gives the families with a version that did not come back. */
		restore(shown: TrashKeys): SkippedFamily[] {
			const { restoreVersion, trashKey } = syncRules();
			const keysOf = byFamily(shown);
			return db.transaction(() =>
				forEachFamily(keysOf.keys(), (id, loaded) => {
					let next = loaded.family;
					let isGone = false;
					for (const key of keysOf.get(id)!) {
						const entry = next.trash.find(({ version }) => trashKey(version) === key);
						if (entry) next = restoreVersion(next, entry.version, phoneClock(now()));
						else isGone = true;
					}
					if (next !== loaded.family) {
						write(next, loaded);
						outbox.add("chat", id, next.versions.length > 0 ? "put" : "delete");
					}
					return isGone ? "missing" : undefined;
				}),
			);
		},

		/**
		 * One day of use. Only the families with a version that leaves are loaded. In
		 * all other families, one statement counts the day. A version before its
		 * notice has NULL, which loses no day.
		 */
		passTrashDay(): TrashStep {
			const due = "SELECT family_id FROM lesson_trash WHERE days_left <= 1";
			const ids = db.all<{ family_id: string }>(`${due} GROUP BY family_id`);
			db.run(
				`UPDATE lesson_trash SET days_left = days_left - 1
				 WHERE days_left IS NOT NULL AND family_id NOT IN (${due})`,
			);
			return leaveTrash(
				ids.map((row) => row.family_id),
				syncRules().passTrashDay,
			);
		},
		emptyTrash(): TrashStep {
			const ids = db.all<{ family_id: string }>("SELECT DISTINCT family_id FROM lesson_trash");
			return leaveTrash(
				ids.map((row) => row.family_id),
				syncRules().emptyTrash,
			);
		},

		/** The folder of each lesson record of this phone. Null: the top level. */
		folders: (): Map<string, string | null> =>
			new Map(
				db
					.all<{ id: string; folder_id: string | null }>(
						"SELECT id, folder_id FROM chats WHERE origin <> 'mirror'",
					)
					.map((row) => [row.id, row.folder_id]),
			),

		/** The learner moves one version to a folder. Null is the top level. */
		moveToFolder(recordId: string, folderId: string | null): void {
			const row = rows.rowOf(recordId);
			if (!row || row.origin === "mirror") throw new LessonUnavailableError("missing");
			if (row.folder_id === folderId) return;
			const { family: id } = infoOfRow(row);
			change(id, (family) => {
				const at = liveRows(id).findIndex((live) => live.id === recordId);
				const { moveVersion } = syncRules();
				return {
					...family,
					versions: family.versions.map((version, i) =>
						i === at ? moveVersion(version, folderId, phoneClock(now())) : version,
					),
				};
			});
		},

		/** Gives the family of a lesson record. A copy has the id of its lesson. One read for all records. */
		familyIds(): (recordId: string) => string {
			const copies = new Map(
				db
					.all<{ id: string; family_id: string }>(
						"SELECT id, family_id FROM chats WHERE family_id IS NOT NULL",
					)
					.map((row) => [row.id, row.family_id]),
			);
			return (recordId) => copies.get(recordId) ?? recordId;
		},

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
				const record = savedOrNull<DeleteRecord>(json, isDeleteRecord);
				if (record?.carrier === carrier && !record.cancelled && record.heldIds.length === 0)
					db.run("DELETE FROM delete_records WHERE family_id = ? AND seq = ?", family_id, seq);
			}
		},
	};
}
