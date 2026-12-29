/**
 * The stores of the two-way sync together (ADR 0005, slice S3), and the steps
 * that need more than one of them. Slice S6 uses it for the transfer, and slice
 * S7 for the Trash and the notices.
 */
import type { SettledHashes } from "@orbitutor/core/sync/index";

import type { BrokenRow, ComputerRows } from "./computer-rows";
import type { FamilyStore, SkippedFamily } from "./family-store";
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
	/**
	 * The learner empties the Trash, with the ideas and the notes in it. It gives
	 * the lessons that stay, because this app cannot read them.
	 */
	emptyTrash(): SkippedFamily[];
	/** The learner removed the computer. No lesson, idea or note goes away. */
	removeComputer(computer: string): void;
	/** The rows that this app cannot read, for a message and a log. They stay in the store. */
	brokenRows(): BrokenRow[];
}

export function createSyncStore(
	db: SqlDatabase,
	computers: ComputerRows,
	stores: Pick<SyncStore, "families" | "graph" | "organization" | "practice" | "pictures">,
): SyncStore {
	const { families, graph, organization, practice } = stores;
	return {
		...stores,
		settled: computers.settled,
		saveSettled: computers.saveSettled,
		passTrashDay(today) {
			return db.transaction(() => {
				const last = db.first<{ value: string }>(
					"SELECT value FROM meta WHERE key = ?",
					TRASH_DAY_KEY,
				);
				if (!syncRules().isNewTrashDay(today, last?.value ?? null)) return false;
				db.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", TRASH_DAY_KEY, today);
				graph.passDay();
				graph.eraseAfterTrash(families.passTrashDay().left);
				return true;
			});
		},
		emptyTrash() {
			return db.transaction(() => {
				graph.emptyTrash();
				const { left, skipped } = families.emptyTrash();
				graph.eraseAfterTrash(left);
				return skipped;
			});
		},
		removeComputer(computer) {
			db.transaction(() => {
				computers.removeComputer(computer);
				practice.removeComputer(computer);
				families.removeCarrier(computer);
			});
		},
		brokenRows: () => [
			...computers.brokenRows(),
			...graph.brokenRows(),
			...organization.brokenRows(),
		],
	};
}
