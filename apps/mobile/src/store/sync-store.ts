/**
 * The stores of the two-way sync together (ADR 0005, slice S3), and the steps
 * that need more than one of them. Slice S6 uses it for the transfer, and slice
 * S7 for the Trash and the notices.
 */
import type { SettledHashes } from "@orbitutor/core/sync/index";

import type { FamilyStore } from "./family-store";
import type { GraphSync } from "./graph-sync";
import type { OrganizationStore } from "./organization-store";
import type { Pictures } from "./pictures";
import type { PhonePracticeStore } from "./practice-store";
import type { SqlDatabase } from "./sql";
import { syncRules } from "./sync-rules";

const TRASH_DAY_KEY = "trash_day";

/** The date of the phone, "YYYY-MM-DD". */
export const localDay = (date: Date): string =>
	[date.getFullYear(), date.getMonth() + 1, date.getDate()]
		.map((part) => String(part).padStart(2, "0"))
		.join("-");

export interface SyncStore {
	families: FamilyStore;
	graph: GraphSync;
	organization: OrganizationStore;
	practice: PhonePracticeStore;
	pictures: Pick<Pictures, "read" | "save">;
	/** The hashes of the last complete sync of one record with a computer. */
	settled(computer: string, record: string): SettledHashes | null;
	saveSettled(computer: string, record: string, hashes: SettledHashes): void;
	/** Counts at most one day of use for each calendar day. True when the day is new. */
	passTrashDay(today: string): boolean;
	/** The learner empties the Trash, with the ideas and the notes in it. */
	emptyTrash(): void;
	/** The learner removed the computer. No lesson, idea or note goes away. */
	removeComputer(computer: string): void;
}

export function createSyncStore(
	db: SqlDatabase,
	stores: Pick<SyncStore, "families" | "graph" | "organization" | "practice" | "pictures">,
): SyncStore {
	const { families, graph, practice } = stores;
	return {
		...stores,
		settled(computer, record) {
			const row = db.first<{ json: string }>(
				"SELECT json FROM settled_hashes WHERE computer_id = ? AND record = ?",
				computer,
				record,
			);
			return row && (JSON.parse(row.json) as SettledHashes);
		},
		saveSettled: (computer, record, hashes) =>
			void db.run(
				"INSERT OR REPLACE INTO settled_hashes (computer_id, record, json) VALUES (?, ?, ?)",
				computer,
				record,
				JSON.stringify(hashes),
			),
		passTrashDay(today) {
			return db.transaction(() => {
				const last = db.first<{ value: string }>(
					"SELECT value FROM meta WHERE key = ?",
					TRASH_DAY_KEY,
				);
				if (last && today <= last.value) return false;
				db.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", TRASH_DAY_KEY, today);
				graph.passDay();
				if (db.first("SELECT 1 AS x FROM lesson_trash LIMIT 1"))
					graph.eraseAfterTrash(families.leaveTrash(syncRules().passTrashDay));
				return true;
			});
		},
		emptyTrash() {
			db.transaction(() => {
				graph.emptyTrash();
				graph.eraseAfterTrash(families.leaveTrash(syncRules().emptyTrash));
			});
		},
		removeComputer(computer) {
			db.transaction(() => {
				graph.removeComputer(computer);
				practice.removeComputer(computer);
				families.removeCarrier(computer);
				db.run("DELETE FROM settled_hashes WHERE computer_id = ?", computer);
			});
		},
	};
}
