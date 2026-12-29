/**
 * GraphStore on SQLite (issue 09), with the rules of the desktop's fs
 * adapter (`src/store/graph.ts`):
 * - the ledgers keep append order, and a read skips a line with a bad shape;
 * - a node id can have more than one line (a link-append); readers merge;
 * - `upsertSource` keeps the source's usage log; `appendSourceUsage` is
 *   idempotent per `startedAt`;
 * - `rewriteLedgers` replaces each given ledger in one transaction;
 * - a store stamped with a newer graph format refuses reads (it throws).
 *
 * Each local write adds an outbox row: one for each new ledger line, one
 * for a source, one for the positions, one for a whole-ledger rewrite.
 *
 * A line from another device has its mark also here (ADR 0005). Thus a rewrite
 * of the read lines keeps the marks. `graph-rows.ts` has the rows.
 */
import type { LineKind } from "@orbitutor/core/sync/index";

import { type GraphStore, type NotesSource, type Position } from "@/lib/shared";

import type { GraphRows, LineRecord } from "./graph-rows";
import type { OutboxEntity, OutboxWriter } from "./outbox";
import type { SqlDatabase } from "./sql";

export { NewerGraphFormatError } from "./graph-rows";

const LEDGER_ENTITY: Record<LineKind, OutboxEntity> = {
	nodes: "graph-node",
	chains: "graph-chain",
	checkpoints: "graph-checkpoint",
	coverage: "graph-coverage",
};

/** The hash of a line is only for the sync. */
const withoutHash = <T extends object>({ hash: _hash, ...line }: LineRecord<T>): T =>
	line as unknown as T;
const withoutMark = (note: LineRecord<NotesSource>): NotesSource => {
	const { carrier: _carrier, relayed: _relayed, sendBack: _sendBack, hash: _hash, ...rest } = note;
	return rest;
};

export function createGraphStore(
	db: SqlDatabase,
	rows: GraphRows,
	outbox: OutboxWriter,
): GraphStore {
	function append(kind: LineKind, line: object): void {
		db.transaction(() => {
			rows.stampFormat();
			outbox.add(LEDGER_ENTITY[kind], String(rows.append(kind, line)), "put");
		});
	}

	/** The next sync calculates the hash of a changed note again. */
	function writeNote(note: LineRecord<NotesSource>): void {
		rows.stampFormat();
		const { hash: _hash, ...line } = note;
		rows.writeNote(line);
		outbox.add("graph-source", note.id, "put");
	}
	const noteOf = (id: string) => rows.readNotes().find((note) => note.id === id);

	return {
		appendNode: (node) => append("nodes", node),
		readNodes: () => rows.read("nodes").map(withoutHash),
		appendChain: (chain) => append("chains", chain),
		readChains: () => rows.read("chains").map(withoutHash),
		appendCheckpoint: (checkpoint) => append("checkpoints", checkpoint),
		readCheckpoints: () => rows.read("checkpoints").map(withoutHash),
		appendCoverage: (entry) => append("coverage", entry),
		readCoverage: () => rows.read("coverage").map(withoutHash),

		// The learner imports the note here, so it is a note of the learner.
		upsertSource(source) {
			db.transaction(() => {
				const known = noteOf(source.id);
				const note = withoutMark(source);
				writeNote(known ? { ...note, extractions: known.extractions } : note);
			});
		},
		readSources: () => rows.readNotes().map(withoutMark),
		deleteSources(ids) {
			if (ids.size === 0) return 0;
			return db.transaction(() => {
				const all = new Set(rows.readNotes().map((note) => note.id));
				let removed = 0;
				for (const id of ids) {
					if (!all.has(id)) continue;
					db.run("DELETE FROM graph_sources WHERE id = ?", id);
					outbox.tombstone("graph-source", id);
					removed++;
				}
				return removed;
			});
		},
		appendSourceUsage(id, entry) {
			db.transaction(() => {
				const source = noteOf(id);
				if (!source) return;
				if (source.extractions?.some((r) => r.startedAt === entry.startedAt)) return;
				writeNote({ ...source, extractions: [...(source.extractions ?? []), entry] });
			});
		},

		readPositions() {
			const out: Record<string, Position> = {};
			for (const row of db.all<{ node_id: string; x: number; y: number }>(
				"SELECT node_id, x, y FROM graph_positions ORDER BY rowid",
			)) {
				const x = Number(row.x);
				const y = Number(row.y);
				if (Number.isFinite(x) && Number.isFinite(y)) out[row.node_id] = { x, y };
			}
			return out;
		},
		writePositions(positions) {
			db.transaction(() => {
				db.run("DELETE FROM graph_positions");
				for (const [id, p] of Object.entries(positions)) {
					db.run("INSERT INTO graph_positions (node_id, x, y) VALUES (?, ?, ?)", id, p.x, p.y);
				}
				outbox.add("graph-positions", "all", "put");
			});
		},

		rewriteLedgers(next) {
			db.transaction(() => {
				for (const [kind, lines] of Object.entries(next) as [LineKind, object[]][]) {
					rows.save(kind, lines);
					// The rewrite replaces the waiting lines of this ledger.
					outbox.drop(LEDGER_ENTITY[kind]);
					outbox.add("graph-ledger", kind, "rewrite");
				}
			});
		},
	};
}
