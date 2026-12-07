/**
 * GraphStore on Postgres, with the rules of the fs adapter (src/store/graph.ts):
 *  - the four ledgers (graph_nodes, graph_chains, graph_checkpoints,
 *    graph_coverage) keep append order by `seq`; a node id can have more than
 *    one line (a link-append) and readers merge;
 *  - reads are strict: a line that does not match the contract shape is
 *    skipped, never guessed at;
 *  - `upsertSource` keeps the existing usage log; `appendSourceUsage` is
 *    idempotent per `startedAt`;
 *  - `writePositions` replaces the whole layout ledger;
 *  - `rewriteLedgers` replaces each given ledger: one PgWrite deletes and
 *    reinserts it, so the replacement commits whole or not at all;
 *  - the graph-family format stamp (graph_meta 'format') is written lazily by
 *    the first append or source write, and a newer stamp makes reads throw.
 *
 * Each ledger line is held in memory as the exact JSON text the fs adapter
 * would append (`JSON.stringify(record)`) and is stored as that text in a
 * `json` column, so reads parse fresh objects (callers can never mutate the
 * snapshot) and a reload returns the same bytes.
 */
import type pg from "pg";
import type {
	CoverageEntry,
	ExtractionRunUsage,
	GraphChain,
	GraphNode,
	NotesSource,
	Position,
	ProvenancePoint,
	SessionCheckpoint,
} from "@orbitutor/core/contracts";
import type { GraphStore } from "@orbitutor/core/ports";
import type { Stores } from "../../server/hosted/active-stores.ts";
import { createGraphFormat, GRAPH_META_KEYS, loadGraphMetaRow } from "./graph-meta.ts";
import type { PgAdapterModule } from "./types.ts";

// ─── shape guards (the fs adapter's, verbatim) ───────────────────────────────

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null;
}

const isString = (v: unknown): v is string => typeof v === "string";

const isProvenancePoint = (v: unknown): v is ProvenancePoint => isRecord(v) && isString(v.chatId) && isString(v.messageId);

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

const isCheckpoint = (v: unknown): v is SessionCheckpoint => isRecord(v) && isString(v.chatId) && isString(v.foldedAt);

const isCoverageEntry = (v: unknown): v is CoverageEntry =>
	isRecord(v) && isString(v.chatId) && isString(v.fp) && typeof v.tokens === "number" && isString(v.foldedAt);

const isNotesSource = (v: unknown): v is NotesSource => isRecord(v) && isString(v.id) && isString(v.filePath) && isString(v.importedAt);

const isPosition = (v: unknown): v is Position =>
	isRecord(v) && typeof v.x === "number" && Number.isFinite(v.x) && typeof v.y === "number" && Number.isFinite(v.y);

function parse(json: string): unknown {
	try {
		return JSON.parse(json);
	} catch {
		return undefined;
	}
}

/** The node_id column of a node line ("" when the line has no string id; reads skip it). */
function nodeIdOf(json: string): string {
	const value = parse(json);
	return isRecord(value) && isString(value.id) ? value.id : "";
}

// ─── tables ──────────────────────────────────────────────────────────────────

export type Ledger = "nodes" | "chains" | "checkpoints" | "coverage";

export const LEDGER_TABLES: Record<Ledger, string> = {
	nodes: "graph_nodes",
	chains: "graph_chains",
	checkpoints: "graph_checkpoints",
	coverage: "graph_coverage",
};

const LEDGERS = Object.keys(LEDGER_TABLES) as Ledger[];

export interface GraphSnapshot {
	/** The graph_meta 'format' row's JSON text, if any. */
	format: string | undefined;
	/** Each ledger's lines in append order, as JSON text. */
	ledgers: Record<Ledger, string[]>;
	/** Notes source records in insertion order: id → JSON text. */
	sources: Map<string, string>;
	/** The layout ledger in insertion order. */
	positions: Map<string, Position>;
}

/** INSERT a ledger's lines in order (seq follows the array order). */
async function insertLines(client: pg.PoolClient, userId: string, ledger: Ledger, lines: readonly string[]): Promise<void> {
	if (lines.length === 0) return;
	const table = LEDGER_TABLES[ledger];
	if (ledger === "nodes") {
		await client.query(
			`INSERT INTO ${table} (user_id, node_id, json)
			 SELECT $1, u.node_id, u.json::json FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS u(node_id, json, n) ORDER BY u.n`,
			[userId, lines.map(nodeIdOf), lines],
		);
	} else {
		await client.query(
			`INSERT INTO ${table} (user_id, json)
			 SELECT $1, u.json::json FROM unnest($2::text[]) WITH ORDINALITY AS u(json, n) ORDER BY u.n`,
			[userId, lines],
		);
	}
}

export type GraphStores = Pick<Stores, "graphStore">;

export const pgGraphModule: PgAdapterModule<GraphStores, GraphSnapshot> = {
	async load(client, userId) {
		const ledgers = {} as Record<Ledger, string[]>;
		for (const ledger of LEDGERS) {
			const { rows } = await client.query<{ json: string }>(
				`SELECT json::text AS json FROM ${LEDGER_TABLES[ledger]} WHERE user_id = $1 ORDER BY seq`,
				[userId],
			);
			ledgers[ledger] = rows.map((row) => row.json);
		}
		const sourceRows = await client.query<{ id: string; json: string }>(
			"SELECT id, json::text AS json FROM graph_sources WHERE user_id = $1 ORDER BY seq",
			[userId],
		);
		const positionRows = await client.query<{ node_id: string; x: number; y: number }>(
			"SELECT node_id, x, y FROM graph_positions WHERE user_id = $1 ORDER BY seq",
			[userId],
		);
		return {
			format: await loadGraphMetaRow(client, userId, GRAPH_META_KEYS.format),
			ledgers,
			sources: new Map(sourceRows.rows.map((row) => [row.id, row.json])),
			positions: new Map(positionRows.rows.map((row) => [row.node_id, { x: Number(row.x), y: Number(row.y) }])),
		};
	},

	create(snapshot, ctx) {
		const { queue, userId } = ctx;
		const format = createGraphFormat(snapshot.format, ctx);
		const ledgers: Record<Ledger, string[]> = {
			nodes: [...snapshot.ledgers.nodes],
			chains: [...snapshot.ledgers.chains],
			checkpoints: [...snapshot.ledgers.checkpoints],
			coverage: [...snapshot.ledgers.coverage],
		};
		const sources = new Map(snapshot.sources);
		let positions = new Map(snapshot.positions);

		function append(ledger: Ledger, record: unknown): void {
			format.ensure();
			const line = JSON.stringify(record);
			ledgers[ledger].push(line);
			queue.enqueue((client) => insertLines(client, userId, ledger, [line]));
		}

		function read<T>(ledger: Ledger, isValid: (v: unknown) => v is T): T[] {
			format.assert();
			return ledgers[ledger].map(parse).filter(isValid);
		}

		/** The valid source records by id, in insertion order (fresh objects). */
		function readSourceMap(): Map<string, NotesSource> {
			format.assert();
			const out = new Map<string, NotesSource>();
			for (const [id, json] of sources) {
				const value = parse(json);
				if (isNotesSource(value)) out.set(id, value);
			}
			return out;
		}

		function writeSource(id: string, source: NotesSource): void {
			format.ensure();
			const json = JSON.stringify(source);
			sources.set(id, json);
			queue.enqueue(async (client) => {
				await client.query(
					"INSERT INTO graph_sources (user_id, id, json) VALUES ($1, $2, $3::json) ON CONFLICT (user_id, id) DO UPDATE SET json = excluded.json",
					[userId, id, json],
				);
			});
		}

		const graphStore: GraphStore = {
			appendNode: (node) => append("nodes", node),
			readNodes: () => read("nodes", isGraphNode),
			appendChain: (assertion) => append("chains", assertion),
			readChains: () => read("chains", isGraphChain),
			appendCheckpoint: (checkpoint) => append("checkpoints", checkpoint),
			readCheckpoints: () => read("checkpoints", isCheckpoint),
			appendCoverage: (entry) => append("coverage", entry),
			readCoverage: () => read("coverage", isCoverageEntry),

			upsertSource(source: NotesSource): void {
				const prev = readSourceMap().get(source.id);
				writeSource(source.id, prev ? { ...source, extractions: prev.extractions } : source);
			},
			readSources(): NotesSource[] {
				return [...readSourceMap().values()];
			},
			deleteSources(ids: ReadonlySet<string>): number {
				if (ids.size === 0) return 0;
				const all = readSourceMap();
				const removed = [...ids].filter((id) => all.has(id));
				if (removed.length === 0) return 0;
				for (const id of removed) sources.delete(id);
				queue.enqueue(async (client) => {
					await client.query("DELETE FROM graph_sources WHERE user_id = $1 AND id = ANY($2::text[])", [userId, removed]);
				});
				return removed.length;
			},
			appendSourceUsage(id: string, entry: ExtractionRunUsage): void {
				const source = readSourceMap().get(id);
				if (!source) return; // no such source — nothing to bill against
				if (source.extractions?.some((r) => r.startedAt === entry.startedAt)) return;
				writeSource(id, { ...source, extractions: [...(source.extractions ?? []), entry] });
			},

			readPositions(): Record<string, Position> {
				const out: Record<string, Position> = {};
				for (const [id, p] of positions) out[id] = { x: p.x, y: p.y };
				return out;
			},
			writePositions(next: Record<string, Position>): void {
				// Only what the fs ledger would read back: finite x and y.
				positions = new Map();
				for (const [id, value] of Object.entries(next)) {
					if (isPosition(value)) positions.set(id, { x: value.x, y: value.y });
				}
				const rows = [...positions];
				queue.enqueue(async (client) => {
					await client.query("DELETE FROM graph_positions WHERE user_id = $1", [userId]);
					if (rows.length === 0) return;
					await client.query(
						`INSERT INTO graph_positions (user_id, node_id, x, y)
						 SELECT $1, u.node_id, u.x, u.y FROM unnest($2::text[], $3::float8[], $4::float8[]) WITH ORDINALITY AS u(node_id, x, y, n) ORDER BY u.n`,
						[userId, rows.map(([id]) => id), rows.map(([, p]) => p.x), rows.map(([, p]) => p.y)],
					);
				});
			},

			rewriteLedgers(next): void {
				const replaced: Array<[Ledger, string[]]> = [];
				for (const ledger of LEDGERS) {
					const records = next[ledger];
					if (records === undefined) continue;
					const lines = records.map((record) => JSON.stringify(record));
					// The snapshot gets its own copy: later appends push onto it,
					// and must not leak into this queued write.
					ledgers[ledger] = [...lines];
					replaced.push([ledger, lines]);
				}
				if (replaced.length === 0) return;
				queue.enqueue(async (client) => {
					for (const [ledger, lines] of replaced) {
						await client.query(`DELETE FROM ${LEDGER_TABLES[ledger]} WHERE user_id = $1`, [userId]);
						await insertLines(client, userId, ledger, lines);
					}
				});
			},
		};

		return { graphStore };
	},
};
