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

import type { SqlDatabase } from "./sql";
import { syncRules } from "./sync-rules";

export type OrganizationStore = ReturnType<typeof createOrganizationStore>;

export function createOrganizationStore(db: SqlDatabase) {
	const all = <T>(table: "folders" | "note_places"): T[] =>
		db
			.all<{ json: string }>(`SELECT json FROM ${table} ORDER BY seq`)
			.map(({ json }) => JSON.parse(json) as T);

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
				db.run(`DELETE FROM ${table}`);
				items.forEach((item, seq) =>
					db.run(`INSERT INTO ${table} (seq, json) VALUES (?, ?)`, seq, JSON.stringify(item)),
				);
			}
		});
	}
	return {
		read,
		save,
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
