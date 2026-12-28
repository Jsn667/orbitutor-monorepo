/**
 * The knowledge graph in the two-way sync (ADR 0005, sections 4 and 6): the
 * lines with their marks and hashes, what a computer removed, and what the
 * phone saves for each computer.
 */
import type {
	GraphLines,
	GraphSyncState,
	GraphView,
	LeftTrash,
	LineKind,
	ReceivedGraph,
	RemovalList,
	SyncFamily,
} from "@orbitutor/core/sync/index";

import type { NotesSource } from "@/lib/shared";

import type { FamilyStore } from "./family-store";
import { LEDGER_TABLES, LINE_KINDS, type GraphRows, type LineRecord } from "./graph-rows";
import type { SqlDatabase } from "./sql";
import { syncRules } from "./sync-rules";

/** The days with a download only because of a false time. Then the phone waits for a change on the computer. */
const EARLY_DAYS = 5;
const RESTORED_KEY = "graph_restored";
const SYNCED_KEY = "graph_synced";
const TABLES = [...Object.values(LEDGER_TABLES), "graph_sources"] as const;

/** An idea, an argument or a note that a computer removed. */
export interface TrashedLine {
	/** Give it to `restore` and `startTrashDays`. */
	id: number;
	computer: string;
	kind: LineKind | "notes";
	line: object;
	/** Null: it needs a notice. */
	daysLeft: number | null;
}

export type GraphSync = ReturnType<typeof createGraphSync>;

export function createGraphSync(db: SqlDatabase, rows: GraphRows, families: FamilyStore) {
	const metaJson = <T>(key: string): T | null => {
		const row = db.first<{ value: string }>("SELECT value FROM meta WHERE key = ?", key);
		return row ? (JSON.parse(row.value) as T) : null;
	};
	const saveMeta = (key: string, value: unknown) =>
		db.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", key, JSON.stringify(value));

	function read(): { lines: GraphLines; notes: LineRecord<NotesSource>[] } {
		const { fromStoredLine, withFamilyIds } = syncRules();
		const good = <T extends object>(kind: LineKind | "notes", list: LineRecord<T>[]) =>
			list.map((line) => fromStoredLine<T>(kind, line));
		const lines: GraphLines = {
			nodes: good("nodes", rows.read("nodes")),
			chains: good("chains", rows.read("chains")),
			coverage: good("coverage", rows.read("coverage")),
			checkpoints: good("checkpoints", rows.read("checkpoints")),
		};
		return {
			lines: withFamilyIds(lines, families.familyIdOf),
			notes: good("notes", rows.readNotes()) as LineRecord<NotesSource>[],
		};
	}
	function saveLines(lines: GraphLines): void {
		const { toStoredLine } = syncRules();
		rows.stampFormat();
		for (const kind of LINE_KINDS)
			rows.save(
				kind,
				(lines[kind] as object[]).map((line) => toStoredLine(kind, line)),
			);
	}

	const lists = (): { computer: string; list: RemovalList }[] =>
		db
			.all<{ computer_id: string; json: string }>("SELECT computer_id, json FROM removal_lists")
			.map((row) => ({ computer: row.computer_id, list: JSON.parse(row.json) as RemovalList }));
	const restored = (): RemovalList => metaJson<RemovalList>(RESTORED_KEY) ?? { ids: [], notes: [] };

	const familyReader = () => {
		const found = new Map<string, SyncFamily | undefined>();
		return (id: string): SyncFamily | undefined => {
			if (!found.has(id)) {
				const result = families.read(id);
				found.set(id, result.state === "ok" ? result.family : undefined);
			}
			return found.get(id);
		};
	};

	function trashRows(): TrashedLine[] {
		return db
			.all<{
				seq: number;
				computer_id: string;
				kind: string;
				days_left: number | null;
				json: string;
			}>("SELECT * FROM graph_trash ORDER BY seq")
			.map((row) => ({
				id: Number(row.seq),
				computer: row.computer_id,
				kind: row.kind as TrashedLine["kind"],
				line: JSON.parse(row.json) as object,
				daysLeft: row.days_left === null ? null : Number(row.days_left),
			}));
	}

	function state(computer: string): GraphSyncState | null {
		const row = db.first<{ json: string }>(
			"SELECT json FROM graph_states WHERE computer_id = ?",
			computer,
		);
		return row && (JSON.parse(row.json) as GraphSyncState);
	}

	let view: { changes: number; view: GraphView } | null = null;

	return {
		read,

		/**
		 * Merges the graph of a computer. What it removed goes to the Trash. A body
		 * with a bad shape throws `SyncRefusal` and changes nothing.
		 */
		receive(raw: unknown, arrival: { carrier: string; now: number }): ReceivedGraph {
			return db.transaction(() => {
				const own = read();
				const others = lists().filter(({ computer }) => computer !== arrival.carrier);
				const result = syncRules().receiveGraph(raw, own, {
					from: "computer",
					...arrival,
					familyOf: familyReader(),
					removed: {
						ids: others.flatMap(({ list }) => list.ids),
						notes: others.flatMap(({ list }) => list.notes),
					},
					restored: restored(),
				});
				saveLines(result.lines);
				rows.saveNotes(
					result.notes.map((note) => syncRules().toStoredLine<NotesSource>("notes", note)),
				);
				const moved = [
					...LINE_KINDS.flatMap((kind) =>
						(result.moved.lines[kind] as object[]).map((line) => ({ kind, line })),
					),
					...result.moved.notes.map((line) => ({ kind: "notes", line })),
				];
				for (const { kind, line } of moved)
					db.run(
						"INSERT INTO graph_trash (computer_id, kind, json) VALUES (?, ?, ?)",
						arrival.carrier,
						kind,
						JSON.stringify(line),
					);
				db.run(
					"INSERT OR REPLACE INTO removal_lists (computer_id, json) VALUES (?, ?)",
					arrival.carrier,
					JSON.stringify(result.received.removed),
				);
				saveMeta(SYNCED_KEY, true);
				return result;
			});
		},

		/** After the first sync, no code removes a redundant argument: give it as `keepRedundantChains`. */
		hasSynced: (): boolean => metaJson<boolean>(SYNCED_KEY) === true,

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

		trash: trashRows,
		/** The learner selected "OK" on a notice with exactly these lines. */
		startTrashDays(ids: readonly number[]): void {
			db.transaction(() => {
				for (const id of ids)
					db.run(
						"UPDATE graph_trash SET days_left = ? WHERE seq = ? AND days_left IS NULL",
						syncRules().SYNC_LIMITS.trashDays,
						id,
					);
			});
		},
		/** The learner restores exactly these lines. They stay on this phone, also after the next sync. */
		restore(ids: readonly number[]): void {
			db.transaction(() => {
				const wanted = new Set(ids);
				const back = trashRows().filter(({ id }) => wanted.has(id));
				if (back.length === 0) return;
				const all = lists().map(({ list }) => list);
				const removedIds = new Set(all.flatMap((list) => list.ids));
				const keep = restored();
				const { lines, notes } = read();
				const next = { ...lines };
				const nextNotes = new Map(notes.map((note) => [note.id, note]));
				for (const { kind, line } of back) {
					if (kind === "notes") {
						const note = line as LineRecord<NotesSource>;
						if (!nextNotes.has(note.id)) nextNotes.set(note.id, note);
						// The removal with the latest time must not take the note again.
						const times = all
							.flatMap((list) => list.notes)
							.filter(({ id }) => id === note.id)
							.map(({ importedAt }) => ({ id: note.id, importedAt }));
						keep.notes.push(
							...(times.length > 0 ? times : [note]).map(({ id, importedAt }) => ({
								id,
								importedAt,
							})),
						);
						continue;
					}
					(next[kind] as object[]) = [...next[kind], line];
					const { id, premises, conclusion } = line as {
						id: string;
						premises?: string[];
						conclusion?: string;
					};
					keep.ids.push(
						...[id, conclusion, ...(premises ?? [])].filter(
							(item): item is string => item !== undefined && removedIds.has(item),
						),
					);
				}
				keep.ids = [...new Set(keep.ids)];
				saveMeta(RESTORED_KEY, keep);
				saveLines(next);
				rows.saveNotes(
					[...nextNotes.values()].map((note) =>
						syncRules().toStoredLine<NotesSource>("notes", note),
					),
				);
				for (const { id } of back) db.run("DELETE FROM graph_trash WHERE seq = ?", id);
			});
		},
		/** One day of use. A line before its notice has NULL, which loses no day. */
		passDay(): void {
			db.run("UPDATE graph_trash SET days_left = days_left - 1");
			db.run("DELETE FROM graph_trash WHERE days_left <= 0");
		},
		emptyTrash: () => void db.run("DELETE FROM graph_trash"),

		/** Erases the hidden ideas of the versions that left the Trash. The next sync gets each graph again. */
		eraseAfterTrash(left: readonly LeftTrash[]): void {
			if (!left.some((item) => item.left.length > 0)) return;
			const computers = db
				.all<{ computer_id: string }>("SELECT computer_id FROM graph_states")
				.map((row) => row.computer_id);
			const result = syncRules().eraseAfterTrash(
				read().lines,
				left,
				computers.map((id) => state(id)!),
			);
			saveLines(result.lines);
			result.states.forEach((next, i) =>
				db.run(
					"UPDATE graph_states SET json = ? WHERE computer_id = ?",
					JSON.stringify(next),
					computers[i]!,
				),
			);
		},

		/**
		 * What the learner sees, or null when nothing can be hidden: no delete record
		 * and no sync. It calculates the view again only after a write.
		 */
		view(): GraphView | null {
			const isPlain =
				metaJson<boolean>(SYNCED_KEY) !== true &&
				db.first("SELECT 1 AS x FROM delete_records LIMIT 1") === null;
			if (isPlain) return null;
			const changes = Number(db.first<{ n: number }>("SELECT total_changes() AS n")!.n);
			if (view?.changes !== changes)
				view = { changes, view: syncRules().graphView(read().lines, familyReader()) };
			return view.view;
		},

		/**
		 * Calculates the hashes of the old lines for about `budgetMs`, and says
		 * whether more lines wait. `after` is the place of the last call.
		 */
		hashSome(budgetMs: number, clock: () => number, after: HashPlace): HashPlace | null {
			const { toStoredLine } = syncRules();
			const end = clock() + budgetMs;
			for (let at = after.table; at < TABLES.length; at++) {
				const table = TABLES[at]!;
				const kind = LINE_KINDS.find((one) => LEDGER_TABLES[one] === table) ?? "notes";
				const start = at === after.table ? after.row : 0;
				let row = start;
				for (;;) {
					const waiting = db.all<{ id: number; json: string }>(
						`SELECT rowid AS id, json FROM ${table} WHERE hash IS NULL AND rowid > ? ORDER BY rowid LIMIT 20`,
						row,
					);
					if (waiting.length === 0) break;
					const isLate = db.transaction(() => {
						for (const { id, json } of waiting) {
							// After each line: a phone has no JIT, and one line can take some milliseconds.
							// But each part does one line, so the calculation always ends.
							if (row !== start && clock() >= end) return true;
							row = Number(id);
							let line: unknown;
							try {
								line = JSON.parse(json);
							} catch {
								continue; // no read gives a broken line
							}
							if (typeof line !== "object" || line === null) continue;
							db.run(
								`UPDATE ${table} SET hash = ? WHERE rowid = ?`,
								toStoredLine(kind, line).hash,
								id,
							);
						}
						return false;
					});
					if (isLate) return { table: at, row };
				}
			}
			return null;
		},

		/** The learner removed the computer. */
		removeComputer(computer: string): void {
			db.run("DELETE FROM removal_lists WHERE computer_id = ?", computer);
			db.run("DELETE FROM graph_states WHERE computer_id = ?", computer);
		},
	};
}

/** Where the calculation of the hashes stopped. */
export interface HashPlace {
	table: number;
	row: number;
}

/**
 * Calculates all missing hashes in small parts. Between two parts, the screen
 * can draw and take a tap. A stop of the app loses only one part.
 */
export async function hashOldLines(
	graph: Pick<GraphSync, "hashSome">,
	budgetMs = 8,
	clock: () => number = () => performance.now(),
	pause: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 0)),
): Promise<void> {
	let place: HashPlace | null = { table: 0, row: 0 };
	while (place) {
		await pause();
		place = graph.hashSome(budgetMs, clock, place);
	}
}
