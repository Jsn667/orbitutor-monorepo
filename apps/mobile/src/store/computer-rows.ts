/**
 * What the phone saves for each computer (ADR 0005, section 6): what it removed,
 * the state of the graph, and the last hashes. A sync can make each of these
 * rows again. Thus a broken row reads as "not here", and the next sync gets the
 * complete data. `brokenRows` tells the caller about it.
 */
import type { GraphSyncState, RemovalList, SettledHashes } from "@orbitutor/core/sync/index";

import { savedOrNull } from "./saved-json";
import type { SqlDatabase } from "./sql";

/** The days with a download only because of a false time. Then the phone waits for a change on the computer. */
const EARLY_DAYS = 5;
const RESTORED_KEY = "graph_restored";
const SYNCED_KEY = "graph_synced";

/** A row that this app cannot read. It has no text of the learner. */
export interface BrokenRow {
	table: string;
	/** The computer that the row belongs to. */
	computer?: string;
}

export const isRemovalList = ({ ids, notes }: Record<string, unknown>): boolean =>
	Array.isArray(ids) && Array.isArray(notes);
const isState = ({ mine, theirs, skipped }: Record<string, unknown>): boolean =>
	typeof mine === "string" && typeof theirs === "string" && Array.isArray(skipped);
const isSettled = ({ mine, theirs }: Record<string, unknown>): boolean =>
	typeof mine === "string" && typeof theirs === "string";

export type ComputerRows = ReturnType<typeof createComputerRows>;

export function createComputerRows(db: SqlDatabase) {
	type Table = "removal_lists" | "graph_states" | "settled_hashes";
	const RULE = { removal_lists: isRemovalList, graph_states: isState, settled_hashes: isSettled };
	const allOf = (table: Table) =>
		db.all<{ computer_id: string; json: string }>(`SELECT computer_id, json FROM ${table}`);

	const meta = (key: string): string | null =>
		db.first<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)?.value ?? null;
	const saveMeta = (key: string, value: unknown) =>
		db.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", key, JSON.stringify(value));

	const removals = (): { computer: string; list: RemovalList }[] =>
		allOf("removal_lists").flatMap((row) => {
			const list = savedOrNull<RemovalList>(row.json, isRemovalList);
			return list ? [{ computer: row.computer_id, list }] : [];
		});

	/**
	 * Null: the phone has no state of the computer. With a broken removal list,
	 * the state is also null. Then the next sync gets the graph and the list again.
	 */
	function state(computer: string): GraphSyncState | null {
		const textOf = (table: Table): string | undefined =>
			db.first<{ json: string }>(`SELECT json FROM ${table} WHERE computer_id = ?`, computer)?.json;
		const list = textOf("removal_lists");
		if (list !== undefined && !savedOrNull(list, isRemovalList)) return null;
		const json = textOf("graph_states");
		return json === undefined ? null : savedOrNull<GraphSyncState>(json, isState);
	}

	return {
		removals,
		saveRemovals: (computer: string, list: RemovalList) =>
			void db.run(
				"INSERT OR REPLACE INTO removal_lists (computer_id, json) VALUES (?, ?)",
				computer,
				JSON.stringify(list),
			),

		/** What the learner restored. A broken list is empty: a sync can then remove a line again, with a new notice. */
		restored: (): RemovalList => {
			const json = meta(RESTORED_KEY);
			return (json && savedOrNull<RemovalList>(json, isRemovalList)) || { ids: [], notes: [] };
		},
		saveRestored: (list: RemovalList) => void saveMeta(RESTORED_KEY, list),

		hasSynced: (): boolean => meta(SYNCED_KEY) !== null,
		saveSynced: () => void saveMeta(SYNCED_KEY, true),

		state,
		/**
		 * Saves the state after a complete sync. A false time in the graph of the
		 * computer starts one download on each day. After some days with the same
		 * graph, the phone waits until the graph of the computer changes.
		 */
		saveState(computer: string, next: GraphSyncState): void {
			db.transaction(() => {
				const before = state(computer);
				const row = db.first<{ early_days: number }>(
					"SELECT early_days FROM graph_states WHERE computer_id = ?",
					computer,
				);
				const isSame = before !== null && before.theirs === next.theirs;
				let days = isSame ? Number(row!.early_days) : 0;
				if (next.triedOn !== undefined && !(isSame && before.triedOn === next.triedOn)) days++;
				const { triedOn, ...rest } = next;
				const saved = triedOn === undefined || days >= EARLY_DAYS ? rest : next;
				db.run(
					"INSERT OR REPLACE INTO graph_states (computer_id, json, early_days) VALUES (?, ?, ?)",
					computer,
					JSON.stringify(saved),
					days,
				);
			});
		},
		/** Changes each good state. A broken one stays as it is. */
		updateStates(change: (states: GraphSyncState[]) => GraphSyncState[]): void {
			const good = allOf("graph_states").flatMap((row) => {
				const value = savedOrNull<GraphSyncState>(row.json, isState);
				return value ? [{ computer: row.computer_id, value }] : [];
			});
			change(good.map(({ value }) => value)).forEach((next, i) =>
				db.run(
					"UPDATE graph_states SET json = ? WHERE computer_id = ?",
					JSON.stringify(next),
					good[i]!.computer,
				),
			);
		},

		settled(computer: string, record: string): SettledHashes | null {
			const row = db.first<{ json: string }>(
				"SELECT json FROM settled_hashes WHERE computer_id = ? AND record = ?",
				computer,
				record,
			);
			return row && savedOrNull<SettledHashes>(row.json, isSettled);
		},
		saveSettled: (computer: string, record: string, hashes: SettledHashes) =>
			void db.run(
				"INSERT OR REPLACE INTO settled_hashes (computer_id, record, json) VALUES (?, ?, ?)",
				computer,
				record,
				JSON.stringify(hashes),
			),

		/** The learner removed the computer. */
		removeComputer(computer: string): void {
			for (const table of Object.keys(RULE))
				db.run(`DELETE FROM ${table} WHERE computer_id = ?`, computer);
		},

		brokenRows(): BrokenRow[] {
			const broken: BrokenRow[] = (Object.keys(RULE) as Table[]).flatMap((table) =>
				allOf(table)
					.filter((row) => !savedOrNull(row.json, RULE[table]))
					.map((row) => ({ table, computer: row.computer_id })),
			);
			const restored = meta(RESTORED_KEY);
			if (restored !== null && !savedOrNull(restored, isRemovalList))
				broken.push({ table: "meta" });
			return broken;
		},
	};
}
