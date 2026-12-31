/**
 * GraphStore — the fs JSONL adapter: the append-only ledgers at
 * config.LEDGER_FILES (contracts.ts "v1 emission").
 *   nodes.jsonl     GraphNode        — one line per node write: the FIRST
 *                                      line for an id defines it; a later
 *                                      line with a REPEATED id is a
 *                                      link-append (session phrasings join
 *                                      aliases, provenance unions); reads
 *                                      merge by id (core/graph.ts getGraph)
 *   chains.jsonl    GraphChain       — one line per chain ASSERTION (a second
 *                                      session asserting the same
 *                                      (premises, conclusion) appends
 *                                      another line; readers merge)
 *   sessions.jsonl  SessionCheckpoint— emission checkpoints (foldedAt)
 *   coverage.jsonl  CoverageEntry    — per-message extraction coverage
 *
 * CHAINS-PRIMARY (owner, 2026-09-30): there is NO edges ledger — the edge
 * view (implication nodes + untyped arrows) is derived in core/graph.ts on
 * every read and never persisted. A stale edges.jsonl left by a pre-chains
 * build is deleted once, here, at adapter load (same doctrine as the
 * events-ledger purge below).
 *
 * Plus config.SOURCES_FILE (sources.json): the imported-notes bookkeeping
 * (NOT a ledger) — one JSON map, src-id → NotesSource, read-modify-write
 * like a chat file. The format-agnostic front door (2026-09-13).
 *
 * Implements core/ports.ts GraphStore. data/graph/* is exclusively this
 * adapter's. Reads are strict against the contracts.ts shapes (the 2026-09-02
 * graph redesign): corrupt lines are skipped, never guessed at — the ledgers
 * are the source of truth and everything else is derived (core/graph.ts,
 * which takes this port as a parameter). Same idioms as src/store/chats.ts:
 * sync fs, no framework.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { LEDGER_FILES, POSITIONS_FILE, SOURCES_FILE } from "#server/config.ts";
import { assertGraphFormat, ensureGraphFormat, isGraphSynced, stampGraphSynced } from "./graph-format.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import type {
	GraphChain,
	GraphNode,
	ExtractionRunUsage,
	NotesSource,
	Position,
	ProvenancePoint,
	CoverageEntry,
	SessionCheckpoint,
} from "@orbitutor/core/contracts";
import type { GraphStore } from "@orbitutor/core/ports";
import { fromStoredLine, toStoredLine, type Carried, type GraphLines, type LineKind } from "@orbitutor/core/sync/index";

// ─── JSONL primitives ────────────────────────────────────────────────────────

const FILES = {
	nodes: LEDGER_FILES.nodes,
	chains: LEDGER_FILES.chains,
	coverage: LEDGER_FILES.coverage,
	checkpoints: LEDGER_FILES.sessions,
} as const satisfies Record<LineKind, string>;

/** From the first sync, each line has its hash (ADR 0005, section 6). Before it, the files stay as they always were. */
const lineTextOf = (kind: LineKind): ((record: object) => string) =>
	isGraphSynced() ? (record) => JSON.stringify(toStoredLine(kind, record)) : (record) => JSON.stringify(record);

function appendLine(kind: LineKind, record: object): void {
	const file = FILES[kind];
	fs.mkdirSync(path.dirname(file), { recursive: true });
	ensureGraphFormat(); // the lazy format stamp (graph-format.ts)
	fs.appendFileSync(file, `${lineTextOf(kind)(record)}\n`, "utf-8");
}

function readRawLines(file: string): unknown[] {
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf-8");
	} catch {
		return []; // no ledger yet — nothing has ever been emitted
	}
	const out: unknown[] = [];
	for (const line of raw.split("\n")) {
		const value = parsedLine(line);
		if (value !== undefined) out.push(value);
	}
	return out;
}
/** Corrupt line: skip rather than fail the whole read. A torn append must never take the home graph down with it. */
function parsedLine(line: string): unknown {
	const trimmed = line.trim();
	if (trimmed.length === 0) return undefined;
	try {
		return JSON.parse(trimmed);
	} catch {
		return undefined;
	}
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null;
}

const isString = (v: unknown): v is string => typeof v === "string";

/** Strict shape guards — anything not matching a W4 ledger shape is skipped. */
function readValid<T extends object>(kind: LineKind, isValid: (v: unknown) => v is T): Carried<T>[] {
	assertGraphFormat(); // honest refusal on a newer-stamped data dir
	return readRawLines(FILES[kind]).filter(isValid).map((line) => ("hash" in line ? fromStoredLine(kind, line) : line));
}

/** Provenance points are (chatId, messageId) pairs — message-granular. */
const isProvenancePoint = (v: unknown): v is ProvenancePoint =>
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

/** A chain line: premises ≥ 1 (a chain IS an argument — bare propositions
 *  ride the node ledger alone), every member a string, conclusion a string.
 *  Endpoint EXISTENCE is the derivation's concern (it drops dangling
 *  chains); the store only shapes. */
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
	isRecord(v) && isString(v.chatId) && isString(v.fp) && typeof v.tokens === "number" && isString(v.foldedAt);

const IS_LINE: Record<LineKind, (v: unknown) => v is object> = { nodes: isGraphNode, chains: isGraphChain, coverage: isCoverageEntry, checkpoints: isCheckpoint };

// ─── the port implementation ────────────────────────────────────────────────

export const graphStore: GraphStore = {
	appendNode(node: GraphNode): void {
		appendLine("nodes", node);
	},
	/** Raw node lines in append order. A node id may appear on more than
	 *  one line (a later session's LINK-append: phrasings + provenance); the
	 *  derivation (core/graph.ts getGraph) merges lines by id. */
	readNodes(): GraphNode[] {
		return readValid("nodes", isGraphNode);
	},

	/** Append one chain ASSERTION; readers merge lines by (premises,
	 *  conclusion). */
	appendChain(assertion: GraphChain): void {
		appendLine("chains", assertion);
	},
	readChains(): GraphChain[] {
		return readValid("chains", isGraphChain);
	},

	appendCheckpoint(checkpoint: SessionCheckpoint): void {
		appendLine("checkpoints", checkpoint);
	},
	readCheckpoints(): SessionCheckpoint[] {
		return readValid("checkpoints", isCheckpoint);
	},

	appendCoverage(entry: CoverageEntry): void {
		appendLine("coverage", entry);
	},
	readCoverage(): CoverageEntry[] {
		return readValid("coverage", isCoverageEntry);
	},

	// ── imported-notes bookkeeping (config.SOURCES_FILE — a JSON map) ──

	/** Upsert: keeps the existing record's usage log when re-importing. */
	upsertSource(source: NotesSource): void {
		const all = readSourceMap();
		const prev = all[source.id];
		all[source.id] = prev ? { ...source, extractions: prev.extractions } : source;
		writeSourceMap(all);
	},
	readSources(): NotesSource[] {
		return Object.values(readSourceMap());
	},
	deleteSources(ids: ReadonlySet<string>): number {
		if (ids.size === 0) return 0;
		const all = readSourceMap();
		let removed = 0;
		for (const id of ids) if (Object.hasOwn(all, id)) { delete all[id]; removed++; }
		if (removed === 0) return 0;
		writeFileAtomicSync(SOURCES_FILE, JSON.stringify(all, null, "\t"));
		removeLeftoverTemps(SOURCES_FILE); // crash leftovers would still hold the deleted sources
		return removed;
	},
	/** Idempotent per startedAt — same discipline as chats.appendExtractionUsage. */
	appendSourceUsage(id: string, entry: ExtractionRunUsage): void {
		const all = readSourceMap();
		const source = all[id];
		if (!source) return; // no such source — nothing to bill against
		if (source.extractions?.some((r) => r.startedAt === entry.startedAt)) return;
		// A copy: a saved record never changes in place, because its hash belongs to the object.
		all[id] = { ...source, extractions: [...(source.extractions ?? []), entry] };
		writeSourceMap(all);
	},

	// ── the layout ledger (config.POSITIONS_FILE — a JSON map) ──
	readPositions(): Record<string, Position> {
		return readPositionMap();
	},
	writePositions(positions: Record<string, Position>): void {
		writePositionMap(positions);
	},

	/** THE DESTRUCTIVE SEAM (wave 6 session deletion): atomic full-content
	 *  replacement per provided ledger (atomic-write.ts: crashes mid-write
	 *  leave the original ledger and orphan .tmp-* files, never torn
	 *  ledger). Empty arrays write an empty file — a purged ledger reads
	 *  as "nothing yet", same as never-emitted. */
	rewriteLedgers(next: {
		nodes?: GraphNode[];
		chains?: GraphChain[];
		coverage?: CoverageEntry[];
		checkpoints?: SessionCheckpoint[];
	}): void {
		for (const [key, records] of Object.entries(next) as [LineKind, object[]][]) {
			const file = FILES[key];
			fs.mkdirSync(path.dirname(file), { recursive: true });
			// JSONL: one record per line, trailing newline — the reader
			// must see exactly what appendLine would have written.
			const body = records.map(lineTextOf(key)).join("\n") + (records.length > 0 ? "\n" : "");
			writeFileAtomicSync(file, body);
			removeLeftoverTemps(file); // crash leftovers would still hold the purged records
		}
	},
};

// ─── For the sync (ADR 0005, section 6) ──────────────────────────────────────

/** All lines of the files, also the hidden ones, with their marks. */
export const readGraphLines = (): GraphLines => ({
	nodes: graphStore.readNodes(),
	chains: graphStore.readChains(),
	coverage: graphStore.readCoverage(),
	checkpoints: graphStore.readCheckpoints(),
});

/**
 * Throws when a file of the graph is there and the app cannot read it, or when
 * the list of the notes is damaged. The reads above give an empty graph then,
 * and a write from an empty graph would erase the real one.
 */
export function checkGraphFiles(): void {
	for (const file of [...Object.values(FILES), SOURCES_FILE]) {
		try {
			fs.accessSync(file, fs.constants.R_OK);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			continue;
		}
		if (file === SOURCES_FILE && !isRecord(JSON.parse(fs.readFileSync(file, "utf-8")))) throw new Error("the list of the notes is damaged");
	}
}

/** Changes with each write of the ideas or the arguments. */
export const graphStamp = (): string =>
	[LEDGER_FILES.nodes, LEDGER_FILES.chains].map((file) => {
		const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
		return stat ? `${stat.ino}:${stat.size}:${stat.mtimeNs}` : "";
	}).join(" ");

/**
 * The first sync of this data folder. The stamp is first: from there on, an
 * older app refuses the graph and cannot change a line with a saved hash. A stop
 * after the stamp is safe, because the hash of a line with no saved hash is calculated when
 * the sync needs it. The next rewrite of the file saves it.
 */
export function startGraphSync(): void {
	if (isGraphSynced()) return;
	checkGraphFiles();
	assertGraphFormat();
	const old = LINE_KINDS.map((kind) => [kind, readFileBytes(FILES[kind])] as const);
	stampGraphSynced();
	for (const [kind, bytes] of old) {
		if (!bytes) continue;
		writeFileAtomicSync(FILES[kind], [withHashes(kind, bytes)]);
		removeLeftoverTemps(FILES[kind]);
	}
}

const LINE_KINDS = Object.keys(FILES) as LineKind[];
function readFileBytes(file: string): Buffer | null {
	try {
		return fs.readFileSync(file);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}
/** The same lines with their hashes. A line that this app cannot read keeps each byte and its place. */
function withHashes(kind: LineKind, bytes: Buffer): Buffer {
	const isValid = IS_LINE[kind];
	const text = lineTextOf(kind);
	const end = Buffer.from("\n");
	const out: Buffer[] = [];
	for (let at = 0; at < bytes.length;) {
		const next = bytes.indexOf(0x0a, at);
		const line = bytes.subarray(at, next < 0 ? bytes.length : next);
		at += line.length + 1;
		const value = parsedLine(line.toString("utf-8"));
		out.push(isValid(value) ? Buffer.from(text("hash" in value ? fromStoredLine(kind, value) : value)) : line, end);
	}
	return Buffer.concat(out);
}

/** positions.json — { positions, updatedAt }. Read-modify-write, NOT
 *  append-only: the settle is a full-graph computation, so it replaces the
 *  whole map. The updatedAt stamp exists for future live-physics conflict
 *  handling (a browser commit must be able to detect "the graph changed
 *  underneath me"); reads just return the map. */
function readPositionMap(): Record<string, Position> {
	let raw: string;
	try {
		raw = fs.readFileSync(POSITIONS_FILE, "utf-8");
	} catch {
		return {}; // no ledger yet — nothing has ever settled
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!isRecord(parsed) || !isRecord(parsed.positions)) return {};
		const out: Record<string, Position> = {};
		for (const [id, value] of Object.entries(parsed.positions)) {
			if (isPosition(value)) out[id] = { x: value.x, y: value.y };
		}
		return out;
	} catch {
		return {};
	}
}

function writePositionMap(positions: Record<string, Position>): void {
	fs.mkdirSync(path.dirname(POSITIONS_FILE), { recursive: true });
	writeFileAtomicSync(POSITIONS_FILE, JSON.stringify({ positions, updatedAt: new Date().toISOString() }, null, "\t"));
}

const isPosition = (v: unknown): v is Position =>
	isRecord(v) && typeof v.x === "number" && Number.isFinite(v.x) && typeof v.y === "number" && Number.isFinite(v.y);

/** sources.json — { id: NotesSource }. Read-modify-write, NOT append-only:
 *  the usage log lives inside the record (like a chat's JSON file). */
function readSourceMap(): Record<string, NotesSource> {
	assertGraphFormat(); // honest refusal on a newer-stamped data dir
	let raw: string;
	try {
		raw = fs.readFileSync(SOURCES_FILE, "utf-8");
	} catch {
		return {};
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!isRecord(parsed)) return {};
		const out: Record<string, NotesSource> = {};
		for (const [id, value] of Object.entries(parsed)) {
			if (isNotesSource(value)) out[id] = value;
		}
		return out;
	} catch {
		return {};
	}
}

function writeSourceMap(map: Record<string, NotesSource>): void {
	fs.mkdirSync(path.dirname(SOURCES_FILE), { recursive: true });
	ensureGraphFormat(); // the lazy format stamp (graph-format.ts)
	writeFileAtomicSync(SOURCES_FILE, JSON.stringify(map, null, "\t"), { allowInPlaceFallback: true });
}

// ─── one-way purges at adapter load: dead ledgers are exactly the confusion
// the cleanup removes (owner doctrine — nothing reads them, nothing writes
// them, a stale file lying around is a lie). ────────────────────────────────
{
	const graphDir = path.dirname(LEDGER_FILES.nodes);
	for (const legacy of ["edges.jsonl", "events.jsonl"]) {
		// Runtime user records are not assets for instrumentation's build trace.
		const file = path.join(/* turbopackIgnore: true */ graphDir, legacy);
		try {
			if (fs.existsSync(/* turbopackIgnore: true */ file)) {
				fs.rmSync(file);
				console.info(`[graph-store] purged legacy ledger: ${file}`);
			}
		} catch (err) {
			console.warn(`[graph-store] could not purge legacy ledger ${file}:`, err);
		}
	}
}

const isNotesSource = (v: unknown): v is NotesSource =>
	isRecord(v) && isString(v.id) && isString(v.filePath) && isString(v.importedAt);
