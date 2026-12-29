/**
 * The folders on the phone (ADR 0005, section 6). The folder of a lesson is in
 * its version. Only the folders and the places of the imported notes are here.
 */
import type {
	OrganizationMergeResult,
	SyncFolder,
	SyncOrganization,
	SyncPlacement,
} from "@orbitutor/core/sync/index";

import type { BrokenRow } from "./computer-rows";
import { isRecord, savedOrNull } from "./saved-json";
import type { SqlDatabase } from "./sql";
import { syncRules } from "./sync-rules";

export type OrganizationStore = ReturnType<typeof createOrganizationStore>;

/** A folder or a place has an id and a value with a change number. */
const isItem = ({ id, value, change }: Record<string, unknown>): boolean =>
	typeof id === "string" && isRecord(value) && typeof change === "number";

export function createOrganizationStore(db: SqlDatabase) {
	type Table = "folders" | "note_places";
	/** A broken row has a null item. No read gives it, and each save keeps it. */
	const rowsOf = <T extends object>(table: Table): { json: string; item: T | null }[] =>
		db
			.all<{ json: string }>(`SELECT json FROM ${table} ORDER BY seq`)
			.map(({ json }) => ({ json, item: savedOrNull<T>(json, isItem) }));
	const all = <T extends object>(table: Table): T[] =>
		rowsOf<T>(table).flatMap(({ item }) => item ?? []);

	const read = (): SyncOrganization => ({
		folders: all<SyncFolder>("folders"),
		placements: all<SyncPlacement>("note_places"),
	});
	/** Saves all folders and places as they are. A change by the learner must have no mark (`asOwn`). */
	function save({ folders, placements }: SyncOrganization): void {
		db.transaction(() => {
			for (const [table, items] of [
				["folders", folders],
				["note_places", placements],
			] as const) {
				const broken = rowsOf(table).flatMap(({ json, item }) => (item ? [] : json));
				db.run(`DELETE FROM ${table}`);
				[...items.map((item) => JSON.stringify(item)), ...broken].forEach((json, seq) =>
					db.run(`INSERT INTO ${table} (seq, json) VALUES (?, ?)`, seq, json),
				);
			}
		});
	}
	return {
		read,
		save,
		brokenRows: (): BrokenRow[] =>
			(["folders", "note_places"] as const).flatMap((table) =>
				rowsOf(table)
					.filter(({ item }) => item === null)
					.map(() => ({ table })),
			),
		/** Merges the folders of a computer. A body with a bad shape throws `SyncRefusal`. */
		receive(raw: unknown, arrival: { carrier: string; now: number }): OrganizationMergeResult {
			const { mergeOrganization, parseOrganization } = syncRules();
			const received = parseOrganization(raw);
			return db.transaction(() => {
				const used = db.all<{ id: string }>(
					"SELECT DISTINCT folder_id AS id FROM chats WHERE folder_id IS NOT NULL AND origin <> 'mirror'",
				);
				const result = mergeOrganization(read(), received, new Set(used.map(({ id }) => id)), {
					from: "computer",
					...arrival,
				});
				save(result.organization);
				return result;
			});
		},
	};
}
