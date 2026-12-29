/**
 * The knowledge graph in the two-way sync (ADR 0005, sections 4 and 6): the
 * lines with their marks and hashes, what a computer removed, and what the
 * phone saves for each computer.
 */
import type {
	GraphLines,
	GraphView,
	LeftTrash,
	LineKind,
	ReceivedGraph,
	SyncFamily,
} from "@orbitutor/core/sync/index";

import type { NotesSource } from "@/lib/shared";

import type { BrokenRow, ComputerRows } from "./computer-rows";
import type { FamilyStore } from "./family-store";
import { isLine, LEDGER_TABLES, LINE_KINDS, type GraphRows, type LineRecord } from "./graph-rows";
import { savedOrNull } from "./saved-json";
import type { SqlDatabase } from "./sql";
import { syncRules } from "./sync-rules";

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

/** What one computer can have in the Trash of this phone. */
export interface GraphTrashLimit {
	lines: number;
	/** The characters of the lines. */
	chars: number;
}
/** The limit of one graph. */
const defaultLimit = (): GraphTrashLimit => {
	const { graphLines, graphBytes } = syncRules().SYNC_LIMITS;
	return { lines: graphLines, chars: graphBytes };
};
/**
 * The Trash has no place for what this computer removes, because its earlier
 * lines wait there. The phone refuses its complete graph and changes nothing. It
 * never erases a line to make space. The graph arrives again after the learner
 * restores these lines or empties the Trash. When no line of the computer waits,
 * the phone accepts each removal, because the learner has nothing to free.
 */
export class GraphTrashFullError extends Error {
	readonly code = "graph-trash-full";
	constructor(readonly computer: string) {
		super("The Trash has no place for the ideas that a computer removed.");
		this.name = "GraphTrashFullError";
	}
}

export type GraphSync = ReturnType<typeof createGraphSync>;

export function createGraphSync(
	db: SqlDatabase,
	rows: GraphRows,
	families: FamilyStore,
	computers: ComputerRows,
	trashLimit: () => GraphTrashLimit = defaultLimit,
) {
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
			lines: withFamilyIds(lines, families.familyIds()),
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

	/** The lessons with a delete that also hides ideas. After "Restore" they stay in this list. */
	const hidingIds = () =>
		db
			.all<{ id: string }>(
				`SELECT DISTINCT family_id AS id FROM delete_records WHERE instr(json, '"delete-nodes"') > 0`,
			)
			.map(({ id }) => id);

	/** Only a delete with its ideas hides something. The view needs no other family. */
	const hidingFamily = () => {
		const hiding = new Set(hidingIds());
		const familyOf = familyReader();
		return (id: string) => (hiding.has(id) ? familyOf(id) : undefined);
	};

	/** The rows of the Trash. The line of a broken row is null, and the row stays. */
	function trashRows(): (Omit<TrashedLine, "line"> & { line: object | null })[] {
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
				line: savedOrNull(row.json, (value) => isLine(row.kind, value)),
				daysLeft: row.days_left === null ? null : Number(row.days_left),
			}));
	}
	const trash = (): TrashedLine[] =>
		trashRows().filter((row): row is TrashedLine => row.line !== null);

	function moveToTrash(computer: string, moved: { kind: string; line: object }[]): void {
		if (moved.length === 0) return;
		const waiting = db.first<{ lines: number; chars: number | null }>(
			"SELECT COUNT(*) AS lines, SUM(LENGTH(json)) AS chars FROM graph_trash WHERE computer_id = ?",
			computer,
		)!;
		const texts = moved.map(({ line }) => JSON.stringify(line));
		const limit = trashLimit();
		if (
			Number(waiting.lines) > 0 &&
			(Number(waiting.lines) + texts.length > limit.lines ||
				texts.reduce((sum, text) => sum + text.length, Number(waiting.chars)) > limit.chars)
		)
			throw new GraphTrashFullError(computer);
		moved.forEach(({ kind }, i) =>
			db.run(
				"INSERT INTO graph_trash (computer_id, kind, json) VALUES (?, ?, ?)",
				computer,
				kind,
				texts[i]!,
			),
		);
	}

	let view: { changes: number; view: GraphView } | null = null;

	return {
		read,

		/**
		 * Merges the graph of a computer. What it removed goes to the Trash. A body
		 * with a bad shape throws `SyncRefusal`, and a full Trash throws
		 * `GraphTrashFullError`. Then nothing changes.
		 */
		receive(raw: unknown, arrival: { carrier: string; now: number }): ReceivedGraph {
			return db.transaction(() => {
				const own = read();
				const others = computers.removals().filter(({ computer }) => computer !== arrival.carrier);
				const result = syncRules().receiveGraph(raw, own, {
					from: "computer",
					...arrival,
					familyOf: familyReader(),
					removed: {
						ids: others.flatMap(({ list }) => list.ids),
						notes: others.flatMap(({ list }) => list.notes),
					},
					restored: computers.restored(),
				});
				saveLines(result.lines);
				rows.saveNotes(
					result.notes.map((note) => syncRules().toStoredLine<NotesSource>("notes", note)),
				);
				moveToTrash(arrival.carrier, [
					...LINE_KINDS.flatMap((kind) =>
						(result.moved.lines[kind] as object[]).map((line) => ({ kind, line })),
					),
					...result.moved.notes.map((line) => ({ kind: "notes", line })),
				]);
				computers.saveRemovals(arrival.carrier, result.received.removed);
				computers.saveSynced();
				return result;
			});
		},

		hasSynced: computers.hasSynced,
		/**
		 * For the merge of a graph update: true when it must erase no redundant
		 * argument. That is after the first sync, and after a delete that hides ideas:
		 * a hidden argument could make a visible one redundant.
		 */
		keepsRedundantChains: (): boolean => computers.hasSynced() || hidingIds().length > 0,

		state: computers.state,
		saveState: computers.saveState,

		trash,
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
				const back = trash().filter(({ id }) => wanted.has(id));
				if (back.length === 0) return;
				const all = computers.removals().map(({ list }) => list);
				const removedIds = new Set(all.flatMap((list) => list.ids));
				const keep = computers.restored();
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
						id?: string;
						premises?: string[];
						conclusion?: string;
					};
					// The computer can send the removal of this line again, also after an empty list.
					// The ideas of an argument stay only when a computer removed them.
					keep.ids.push(
						...[id, conclusion, ...(premises ?? [])].filter(
							(item): item is string => item !== undefined && (item === id || removedIds.has(item)),
						),
					);
				}
				keep.ids = [...new Set(keep.ids)];
				computers.saveRestored(keep);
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
			computers.updateStates((states) => {
				const result = syncRules().eraseAfterTrash(read().lines, left, states);
				saveLines(result.lines);
				return result.states;
			});
		},

		/**
		 * What the learner sees, or null when nothing can be hidden: no delete record
		 * and no sync. It calculates the view again only after a write.
		 */
		view(): GraphView | null {
			const isPlain =
				!computers.hasSynced() && db.first("SELECT 1 AS x FROM delete_records LIMIT 1") === null;
			if (isPlain) return null;
			const changes = Number(db.first<{ n: number }>("SELECT total_changes() AS n")!.n);
			if (view?.changes !== changes)
				view = { changes, view: syncRules().graphView(read().lines, hidingFamily()) };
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

		brokenRows: (): BrokenRow[] =>
			trashRows()
				.filter(({ line }) => line === null)
				.map(({ computer }) => ({ table: "graph_trash", computer })),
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
