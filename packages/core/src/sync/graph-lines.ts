/**
 * The lines of the knowledge graph in a sync (ADR 0005, section 6): their
 * hashes, what travels, and what a store saves. Pure functions.
 */
import type { CoverageEntry, GraphChain, GraphNode, NotesSource, ProvenancePoint, SessionCheckpoint } from "../contracts/graph.ts";
import { coverageSlots } from "../coverage.ts";
import { cutToBudget, markOf, onWire, type Marked } from "./budget.ts";
import { canonicalJson, hashOf, sha256Hex } from "./hash.ts";
import { isImageId } from "./ids.ts";
import { BUDGETS, SYNC_LIMITS } from "./limits.ts";
import { fileNameOf } from "./message.ts";
import type { SyncFamily } from "./types.ts";

/** A line with its mark. The mark is not in the hash. */
export type Carried<T> = Marked<T> & {
	/** Only on the phone: the computer that sent the line does not have it any more. The phone gives it back. */
	sendBack?: true;
};
const noMark = { carrier: undefined, relayed: undefined, sendBack: undefined };

export interface GraphLines {
	nodes: Carried<GraphNode>[];
	chains: Carried<GraphChain>[];
	coverage: Carried<CoverageEntry>[];
	checkpoints: Carried<SessionCheckpoint>[];
}
export type LineKind = keyof GraphLines;
export const LINE_KINDS: readonly LineKind[] = ["nodes", "chains", "coverage", "checkpoints"];

/** An imported note, as it travels: only its file name, with no folder. */
export type WireNote = Pick<NotesSource, "id" | "filePath" | "importedAt">;

/** What the learner deleted alone on the computer. Only a computer sends it. */
export interface RemovalList {
	/** Ids of ideas and of arguments. */
	ids: string[];
	notes: Pick<NotesSource, "id" | "importedAt">[];
}

export interface WireGraph extends GraphLines {
	notes: Marked<WireNote>[];
	removed: RemovalList;
	/** How many lines of other devices had no place. Then a missing line says nothing. */
	cut?: number;
}

/** A record that a skipped line waits for. */
export type Need = { kind: "family"; id: string } | { kind: "note"; id: string } | { kind: "idea"; id: string } | { kind: "message" | "fingerprint"; family: string; id: string };
export type SkipReason =
	/** It waits for one of the records in `needs`. */
	| "waiting"
	/** The learner removed the idea, the argument or the note. This is not an error. */
	| "removed"
	/** Its id has another argument here. The argument is here with a new id. This is not an error. */
	| "renamed"
	/** The parser refused it. */
	| "shape"
	/** An argument with the same idea two times. */
	| "circle"
	/** A phone sent words or an argument with no evidence, or it marked a lesson as complete. */
	| "evidence"
	/** This device has too many lines of the other device already. */
	| "full"
	/** The time of the note is in the future. */
	| "future";
export interface SkippedLine {
	kind: LineKind | "notes";
	hash: string;
	reason: SkipReason;
	/** Only with the reason "waiting": the line can pass when this device has one of them. */
	needs?: Need[];
}

// ─── Hashes ──────────────────────────────────────────────────────────────────

/** The hashes of the line objects in memory. A copy with a change is a new object, so it never has an old hash. */
interface SavedHash {
	kind: LineKind | "notes";
	hash: string;
}
const known = new WeakMap<object, SavedHash>();

/** The text that tells whether two lines are the same. */
export const lineText = (line: object): string => canonicalJson({ ...line, ...noMark });

/** The same line has the same hash on each device. The device that sent it is not in the hash. */
export function lineHash(kind: LineKind | "notes", line: object): string {
	const saved = known.get(line);
	if (saved?.kind === kind) return saved.hash;
	const hash = hashOf([kind, { ...line, ...noMark }]);
	known.set(line, { kind, hash });
	return hash;
}
/** `copy` has the same fields as `line`, apart from the mark. Thus it has the same hash. */
export function withHashOf<T extends object>(copy: T, line: object): T {
	const saved = known.get(line);
	if (saved) known.set(copy, saved);
	return copy;
}
export const hasHash = (line: object): boolean => known.has(line);

/** A line as a store saves it. The mark, `sendBack` and `hash` are columns, or fields of the line. */
export type StoredLine<T> = Carried<T> & { hash: string };
/** Call it when a store writes a line. */
export const toStoredLine = <T extends object>(kind: LineKind | "notes", line: Carried<T>): StoredLine<T> => ({ ...line, hash: lineHash(kind, line) });
/**
 * Call it when a store reads a line. Without a saved hash, for example for an
 * older line, the sync calculates it again, which is slow for a large graph.
 */
export function fromStoredLine<T extends object>(kind: LineKind | "notes", record: Carried<T> & { hash?: unknown }): Carried<T> {
	const { hash, ...line } = record;
	if (isImageId(hash)) known.set(line, { kind, hash });
	return line as unknown as Carried<T>;
}

/** The hash of a set of line hashes. Half of each one is sufficient to see a change, and it is two times as fast. */
const setHash = (hashes: Iterable<string>): string => sha256Hex([...new Set(hashes)].sort().map((hash) => hash.slice(0, 32)).join(""));

/** The hash of all lines, notes and removals of a device. The order does not matter. */
export function graphHash(graph: WireGraph): string {
	const lines = LINE_KINDS.flatMap((kind) => graph[kind].map((line) => lineHash(kind, line)));
	const notes = graph.notes.map((note) => lineHash("notes", note));
	const { ids, notes: gone } = graph.removed;
	return hashOf([setHash(lines), setHash(notes), [...new Set(ids)].sort(), [...new Set(gone.map((note) => `${note.id} ${note.importedAt}`))].sort()]);
}

// ─── The wire ────────────────────────────────────────────────────────────────

const wireNote = ({ id, filePath, importedAt }: NotesSource): WireNote => ({ id, filePath: fileNameOf(filePath) || "note", importedAt });

/** A line as it travels, with the hash of the saved line. */
function wireLine<T extends object>(line: Carried<T>): T {
	const { sendBack: _sendBack, ...rest } = line;
	return withHashOf(onWire(rest as unknown as Marked<T>), line);
}

/**
 * What a device sends. A phone gives `to`: a computer does not get its own lines
 * back, apart from the ones that it does not have any more. A phone sends no removals.
 */
export function wireGraph(lines: GraphLines, notes: readonly Marked<NotesSource>[], removed: RemovalList = { ids: [], notes: [] }, to?: string): WireGraph {
	const all = [
		...notes.map((line) => ({ kind: "notes" as const, line, size: { ...wireNote(line), carrier: line.carrier, relayed: line.relayed } })),
		...LINE_KINDS.flatMap((kind) => (lines[kind] as Carried<object>[]).filter((line) => to === undefined || line.carrier !== to || line.sendBack).map((line) => ({ kind, line, size: line }))),
	];
	const { items, cut } = cutToBudget<object>(all.map((item) => item.size), BUDGETS.graph);
	const kept = new Set(items);
	const out = { nodes: [], chains: [], coverage: [], checkpoints: [], notes: [] } as unknown as Record<LineKind | "notes", object[]>;
	for (const { kind, line, size } of all) if (kept.has(size)) out[kind].push(kind === "notes" ? onWire({ ...wireNote(line as NotesSource), ...markOf(line) }) : wireLine(line));
	return { ...(out as unknown as Omit<WireGraph, "removed">), removed: { ids: removed.ids.slice(-SYNC_LIMITS.graphLines), notes: removed.notes.slice(-SYNC_LIMITS.removedNotes) }, ...(cut > 0 ? { cut } : {}) };
}

/** Lines of a copy get the id of its lesson. Provenance and coverage always use the family id. */
export function withFamilyIds(lines: GraphLines, familyIdOf: (recordId: string) => string): GraphLines {
	const chat = <T extends { chatId: string }>(item: T): T => {
		const chatId = familyIdOf(item.chatId);
		return chatId === item.chatId ? item : { ...item, chatId };
	};
	const evidence = <T extends { provenance: ProvenancePoint[] }>(line: T): T => {
		const provenance = line.provenance.map(chat);
		return provenance.every((point, i) => point === line.provenance[i]) ? line : { ...line, provenance };
	};
	return { nodes: lines.nodes.map(evidence), chains: lines.chains.map(evidence), coverage: lines.coverage.map(chat), checkpoints: lines.checkpoints.map(chat) };
}

// ─── What a device knows of a lesson ─────────────────────────────────────────

/** What a device knows of a lesson, for the checks of the lines from a phone. */
export interface FamilyEvidence {
	/** The messages in the lessons, in the Trash and in the delete records. */
	messageIds: ReadonlySet<string>;
	/** The coverage fingerprints of the messages with `madeOn: "phone"`. */
	phoneFingerprints: ReadonlySet<string>;
}
export function familyEvidence(family: SyncFamily): FamilyEvidence {
	const lists = [...family.versions, ...family.trash.map((entry) => entry.version)].map((version) => version.messages);
	return {
		messageIds: new Set([...lists.flat().map((m) => m.id), ...family.deletes.flatMap((record) => record.messageIds)]),
		phoneFingerprints: new Set(lists.flatMap((messages) => coverageSlots(messages).filter((slot) => slot.tokens > 0 && slot.message.madeOn === "phone").map((slot) => slot.fp))),
	};
}
