/**
 * The knowledge graph and the imported notes in the sync (ADR 0005, section 6).
 *
 * A phone only adds lines. The worker calculates the merge and writes complete
 * new files (`prepareGraph`). The server then gives them their names
 * (`commitGraph`). A new file is the old one, byte for byte, with the new lines
 * after it. Thus no merge can lose a line, also not one that this app cannot read.
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { GRAPH_FORMAT_FILE, LEDGER_FILES, SOURCES_FILE } from "#server/config.ts";
import type { NotesSource } from "@orbitutor/core/contracts";
import { emit } from "@orbitutor/core/events";
import { receiveGraph, toStoredLine, wireGraph, withFamilyIds, type Carried, type GraphLines, type LineKind, type RemovalList, type SkippedLine, type SyncFamily, type WireGraph } from "@orbitutor/core/sync/index";
import { putFileSync, writeReadyFile } from "./atomic-write.ts";
import { isGraphNewer } from "./graph-format.ts";
import { checkGraphFiles, graphStore, readGraphLines } from "./graph.ts";
import { familyIdOf, readFamily } from "./sync-load.ts";
import { countGrowth, type Growth } from "./sync-received.ts";
import { NewerListError, readRemoved, REMOVED_FILE } from "./sync-removed.ts";

/**
 * The order of the write. An idea can need a note, and an argument needs its
 * ideas. The coverage says that a message is done, so it comes after all ideas.
 * Thus a stop between two files leaves a good graph, and the same request adds the rest.
 */
const LINE_FILES: readonly (readonly [LineKind, string])[] = [["nodes", LEDGER_FILES.nodes], ["chains", LEDGER_FILES.chains], ["coverage", LEDGER_FILES.coverage], ["checkpoints", LEDGER_FILES.sessions]];

/** Changes with each write of a file that the graph of the sync comes from. */
export const graphSyncStamp = (): string =>
	[GRAPH_FORMAT_FILE, REMOVED_FILE, SOURCES_FILE, ...LINE_FILES.map(([, file]) => file)].map((file) => {
		const stat = fs.statSync(/* turbopackIgnore: true */ file, { bigint: true, throwIfNoEntry: false });
		return stat ? `${stat.ino}:${stat.size}:${stat.mtimeNs}` : "";
	}).join(" ");

interface SyncedGraph {
	lines: GraphLines;
	notes: Carried<NotesSource>[];
	removed: RemovalList;
}
export type GraphProblem = "unreadable" | "newer";

/** The strict read. The other readers give an empty graph for a file that they cannot read, and a merge must not start from that. */
export function readSyncedGraph(): GraphProblem | SyncedGraph {
	try {
		if (isGraphNewer()) return "newer";
		checkGraphFiles();
		return { lines: withFamilyIds(readGraphLines(), familyIdOf), notes: graphStore.readSources(), removed: readRemoved() };
	} catch (error) {
		console.error("[sync] the graph cannot be read. The app does not change it:", error);
		return error instanceof NewerListError ? "newer" : "unreadable";
	}
}
/** What a phone gets: no device id, no path of a note. */
export const wireOf = ({ lines, notes, removed }: SyncedGraph): WireGraph => wireGraph(lines, notes, removed);

/** All changes of the graph files. It can go from the worker to the server. */
export interface GraphWrite {
	stamp: string;
	files: { file: string; ready: string }[];
}
export interface GraphMergeAnswer {
	skipped: SkippedLine[];
	/** The new lines that had no place. */
	full: number;
	early: boolean;
}
export type PreparedGraph = { state: GraphProblem } | { state: "ready"; write: GraphWrite; growth: Growth; answer: GraphMergeAnswer };

/** Merges the graph of a phone. It changes no file of the graph. Throws `SyncRefusal` for a bad body. `folder` is a new empty folder on the same disk. */
export function prepareGraph(raw: unknown, arrival: { carrier: string; now: number }, folder: string): PreparedGraph {
	const stamp = graphSyncStamp();
	const own = readSyncedGraph();
	if (typeof own === "string") return { state: own };
	const familyOf = (id: string): SyncFamily | undefined => {
		const read = readFamily(id);
		return read.state === "ok" ? read.family : undefined;
	};
	const merged = receiveGraph(raw, own, { from: "phone", ...arrival, familyOf, removed: own.removed });
	const files: GraphWrite["files"] = [];
	let bytes = 0;
	const ready = (file: string, parts: readonly (string | Uint8Array)[], added: number) => {
		const name = path.join(/* turbopackIgnore: true */ folder, randomUUID());
		writeReadyFile(name, parts, 0o666);
		files.push({ file, ready: name });
		bytes += Math.max(0, added);
	};
	const known = new Set(own.notes);
	const notes = merged.notes.filter((note) => !known.has(note));
	if (notes.length > 0) {
		const old = readBytes(SOURCES_FILE);
		const text = withNotes(old, notes);
		ready(SOURCES_FILE, [text], Buffer.byteLength(text) - old.length);
	}
	for (const [kind, file] of LINE_FILES) {
		// A phone removes no line, so the new ones are after the own ones.
		const added = (merged.lines[kind] as object[]).slice(own.lines[kind].length);
		if (added.length === 0) continue;
		const old = readBytes(file);
		const text = added.map((line) => `${JSON.stringify(toStoredLine(kind, line))}\n`).join("");
		const isCut = old.length > 0 && old.at(-1) !== 0x0a;
		ready(file, [old, isCut ? `\n${text}` : text], Buffer.byteLength(text));
	}
	return {
		state: "ready",
		write: { stamp, files },
		growth: { bytes, lessons: 0, deletes: 0 },
		answer: { skipped: merged.skipped, full: merged.skipped.filter((line) => line.reason === "full").length, early: merged.early },
	};
}

/** Throws each error, apart from a missing file. */
function readBytes(file: string): Uint8Array {
	try {
		return fs.readFileSync(/* turbopackIgnore: true */ file);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Uint8Array();
		throw error;
	}
}
/** The file with the new notes. An entry that this app cannot read stays as it is. */
function withNotes(old: Uint8Array, notes: readonly NotesSource[]): string {
	const saved = old.length > 0 ? (JSON.parse(new TextDecoder().decode(old)) as Record<string, unknown>) : {};
	return JSON.stringify(Object.fromEntries([...Object.entries(saved), ...notes.map((note) => [note.id, note] as const)]), null, "\t");
}

/**
 * Gives the new files their names. It has no `await`. False: the graph changed
 * after the preparation, so the caller prepares it again.
 */
export function commitGraph({ stamp, files }: GraphWrite, growth: Growth, now: number): boolean {
	if (graphSyncStamp() !== stamp || files.some(({ ready }) => !fs.existsSync(/* turbopackIgnore: true */ ready))) return false;
	if (files.length === 0) return true;
	countGrowth(growth, now);
	try {
		for (const { file, ready } of files) putFileSync(file, { ready });
	} catch (error) {
		if (graphSyncStamp() === stamp) countGrowth(growth, now, true);
		throw error;
	} finally {
		// Also after an error: some of the files can be new.
		emit("sources-changed", {});
		emit("activity-changed", {});
	}
	return true;
}
