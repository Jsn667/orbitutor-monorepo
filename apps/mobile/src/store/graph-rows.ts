/**
 * The rows of the knowledge graph (ADR 0005): how a line becomes a row, and a
 * row becomes a line. The JSON of a row never has the mark or the hash, which
 * are columns. `graph-store.ts` (the port) and `graph-sync.ts` use it.
 *
 * A row with a bad shape stays in the table. No read gives it.
 */
import type { Carried, GraphLines, LineKind } from "@orbitutor/core/sync/index";

import {
	CURRENT_GRAPH_FORMAT_VERSION,
	type CoverageEntry,
	type GraphChain,
	type GraphNode,
	type NotesSource,
	type SessionCheckpoint,
} from "@/lib/shared";

import { markColumns, markOfRow } from "./chat-rows";
import { isRecord } from "./saved-json";
import type { SqlDatabase } from "./sql";

export type LedgerTable = "graph_nodes" | "graph_chains" | "graph_checkpoints" | "graph_coverage";
export const LEDGER_TABLES: Record<LineKind, LedgerTable> = {
	nodes: "graph_nodes",
	chains: "graph_chains",
	coverage: "graph_coverage",
	checkpoints: "graph_checkpoints",
};
export const LINE_KINDS = Object.keys(LEDGER_TABLES) as LineKind[];

const FORMAT_KEY = "graph_format";

/** The graph data was written by a newer build. The same text as the desktop's guard. */
export class NewerGraphFormatError extends Error {
	constructor(found: number) {
		super(
			`Graph data is stamped with format version ${found}, but this build understands only ${CURRENT_GRAPH_FORMAT_VERSION}.`,
		);
		this.name = "NewerGraphFormatError";
	}
}

const isString = (v: unknown): v is string => typeof v === "string";
const isProvenancePoint = (v: unknown) =>
	isRecord(v) && isString(v.chatId) && isString(v.messageId);

const isGraphNode = (v: unknown): v is GraphNode =>
	isRecord(v) &&
	isString(v.id) &&
	isString(v.name) &&
	isString(v.statement) &&
	Array.isArray(v.aliases) &&
	v.aliases.every(isString) &&
	isString(v.createdAt) &&
	Array.isArray(v.provenance) &&
	v.provenance.every(isProvenancePoint);

const isGraphChain = (v: unknown): v is GraphChain =>
	isRecord(v) &&
	isString(v.id) &&
	Array.isArray(v.premises) &&
	v.premises.length > 0 &&
	v.premises.every(isString) &&
	isString(v.conclusion) &&
	Array.isArray(v.provenance) &&
	v.provenance.every(isProvenancePoint) &&
	isString(v.createdAt);

const isCheckpoint = (v: unknown): v is SessionCheckpoint =>
	isRecord(v) && isString(v.chatId) && isString(v.foldedAt);

const isCoverageEntry = (v: unknown): v is CoverageEntry =>
	isRecord(v) &&
	isString(v.chatId) &&
	isString(v.fp) &&
	typeof v.tokens === "number" &&
	isString(v.foldedAt);

const isNotesSource = (v: unknown): v is NotesSource =>
	isRecord(v) && isString(v.id) && isString(v.filePath) && isString(v.importedAt);

const IS_LINE: Record<LineKind | "notes", (v: unknown) => boolean> = {
	nodes: isGraphNode,
	chains: isGraphChain,
	coverage: isCoverageEntry,
	checkpoints: isCheckpoint,
	notes: isNotesSource,
};
/** True for a line with the shape of its kind. */
export const isLine = (kind: string, value: unknown): boolean =>
	Object.hasOwn(IS_LINE, kind) && IS_LINE[kind as LineKind](value);
const tableOf = (kind: LineKind | "notes") =>
	kind === "notes" ? "graph_sources" : LEDGER_TABLES[kind];

/** The id column of a node line. A line with no id gets "" (the read skips it). */
function nodeIdOf(line: object): string {
	const { id } = line as { id?: unknown };
	return typeof id === "string" ? id : "";
}

/** A line with the columns of its row. `hash` is not in it before `graph-hashes.ts` calculated it. */
export type LineRecord<T> = Carried<T> & { hash?: string };
interface Row {
	id: number;
	json: string;
	carrier: string | null;
	relayed: number;
	send_back: number;
	hash: string | null;
}

/** The text of a line for its row. */
function jsonOf(line: object): string {
	const {
		carrier: _carrier,
		relayed: _relayed,
		sendBack: _sendBack,
		hash: _hash,
		...rest
	} = line as LineRecord<object>;
	return JSON.stringify(rest);
}
const columnsOf = (line: LineRecord<object>) =>
	[...markColumns(line), line.sendBack ? 1 : 0, line.hash ?? null] as const;

export type GraphRows = ReturnType<typeof createGraphRows>;

export function createGraphRows(db: SqlDatabase) {
	function assertFormat(): void {
		const row = db.first<{ value: string }>("SELECT value FROM meta WHERE key = ?", FORMAT_KEY);
		const version = row ? Number(row.value) : null;
		if (version !== null && version > CURRENT_GRAPH_FORMAT_VERSION)
			throw new NewerGraphFormatError(version);
	}
	function stampFormat(): void {
		db.run(
			"INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)",
			FORMAT_KEY,
			String(CURRENT_GRAPH_FORMAT_VERSION),
		);
	}

	/** The good rows in their order, each one with its line. */
	function readRows(kind: LineKind | "notes"): { row: Row; line: LineRecord<object> }[] {
		assertFormat();
		const rows = db.all<Row>(
			`SELECT rowid AS id, json, carrier, relayed, send_back, hash FROM ${tableOf(kind)} ORDER BY rowid`,
		);
		return rows.flatMap((row) => {
			let line: unknown;
			try {
				line = JSON.parse(row.json);
			} catch {
				return [];
			}
			if (!IS_LINE[kind](line)) return [];
			return [
				{
					row,
					line: {
						...(line as object),
						...markOfRow(row),
						...(Number(row.send_back) === 1 ? { sendBack: true as const } : {}),
						...(row.hash === null ? {} : { hash: row.hash }),
					},
				},
			];
		});
	}
	const read = <K extends LineKind>(kind: K): LineRecord<GraphLines[K][number]>[] =>
		readRows(kind).map(({ line }) => line) as LineRecord<GraphLines[K][number]>[];
	const readNotes = (): LineRecord<NotesSource>[] =>
		readRows("notes").map(({ line }) => line) as LineRecord<NotesSource>[];

	/** Adds one line at the end and gives the number of its row. */
	function append(kind: LineKind, line: object): number {
		const table = LEDGER_TABLES[kind];
		const [columns, values] =
			table === "graph_nodes" ? ["id, ", [nodeIdOf(line)]] : ["", [] as string[]];
		const params = [...values, jsonOf(line), ...columnsOf(line)];
		return Number(
			db.first<{ seq: number }>(
				`INSERT INTO ${table} (${columns}json, carrier, relayed, send_back, hash)
				 VALUES (${params.map(() => "?").join(", ")}) RETURNING seq`,
				...params,
			)!.seq,
		);
	}

	/**
	 * Makes the good rows of a ledger equal to `next`. A rule only removes lines and
	 * adds lines at the end, so most rows stay. For any other change, it writes
	 * all lines again. A row with a bad shape stays.
	 */
	function save(kind: LineKind, next: readonly object[]): void {
		const table = LEDGER_TABLES[kind];
		const rows = readRows(kind).map(({ row }) => row);
		const texts = next.map(jsonOf);
		const known = new Set(rows.map(({ json }) => json));
		const drop = (row: Row) => db.run(`DELETE FROM ${table} WHERE seq = ?`, row.id);
		let at = 0;
		let done = 0;
		const gone: Row[] = [];
		const kept: Row[] = [];
		for (; done < next.length && known.has(texts[done]!); done++) {
			while (at < rows.length && rows[at]!.json !== texts[done]) gone.push(rows[at++]!);
			if (at === rows.length) break;
			kept.push(rows[at++]!);
		}
		gone.push(...rows.slice(at));
		if (texts.slice(done).some((text) => known.has(text))) {
			// The order is different: a short way is not possible.
			rows.forEach(drop);
			for (const line of next) append(kind, line);
			return;
		}
		gone.forEach(drop);
		kept.forEach((row, i) => {
			const columns = columnsOf(next[i] as LineRecord<object>);
			const before = [row.carrier, Number(row.relayed), Number(row.send_back), row.hash];
			// A line with no hash can come from a caller that does not know the hash of the row.
			const after = [...columns.slice(0, 3), columns[3] ?? row.hash];
			if (after.some((value, j) => value !== before[j]))
				db.run(
					`UPDATE ${table} SET carrier = ?, relayed = ?, send_back = ?, hash = ? WHERE seq = ?`,
					...after,
					row.id,
				);
		});
		for (const line of next.slice(done)) append(kind, line);
	}

	function writeNote(note: LineRecord<NotesSource>): void {
		db.run(
			`INSERT INTO graph_sources (id, json, carrier, relayed, send_back, hash) VALUES (?, ?, ?, ?, ?, ?)
			 ON CONFLICT (id) DO UPDATE SET json = excluded.json, carrier = excluded.carrier,
			   relayed = excluded.relayed, send_back = excluded.send_back, hash = excluded.hash`,
			note.id,
			jsonOf(note),
			...columnsOf(note),
		);
	}
	/** Makes the notes equal to `next`. */
	function saveNotes(next: readonly LineRecord<NotesSource>[]): void {
		const before = new Map(readNotes().map((note) => [note.id, note]));
		for (const note of next) {
			const known = before.get(note.id);
			before.delete(note.id);
			if (
				known &&
				jsonOf(known) === jsonOf(note) &&
				columnsOf(known).every((value, i) => value === columnsOf(note)[i])
			)
				continue;
			writeNote(note);
		}
		for (const id of before.keys()) db.run("DELETE FROM graph_sources WHERE id = ?", id);
	}

	return { stampFormat, read, readNotes, append, save, writeNote, saveNotes };
}
