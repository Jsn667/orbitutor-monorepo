/**
 * The merge of the knowledge graph (ADR 0005, section 6). Pure functions.
 *
 * A merge only adds lines. It never erases a line of this device, and it hides
 * no argument. `graph-view.ts` calculates what the learner sees.
 */
import type { CoverageEntry, GraphChain, GraphNode, NotesSource, ProvenancePoint, SessionCheckpoint } from "../contracts/graph.ts";
import { chainKey } from "../graph.ts";
import { Intake, type Marked } from "./budget.ts";
import { familyEvidence, hasHash, LINE_KINDS, lineHash, lineText, withHashOf } from "./graph-lines.ts";
import type { Carried, FamilyEvidence, GraphLines, LineKind, Need, RemovalList, SkippedLine, SkipReason, WireGraph, WireNote } from "./graph-lines.ts";
import { sha256Hex } from "./hash.ts";
import { isContentId, isNoteId } from "./ids.ts";
import { BUDGETS, SYNC_LIMITS } from "./limits.ts";
import { parseGraph } from "./parse.ts";
import { type Arrival, type SyncFamily } from "./types.ts";

export interface GraphMergeContext extends Arrival {
	/** All that this device knows of a lesson, also when it has only delete records. */
	familyOf: (id: string) => SyncFamily | undefined;
	/**
	 * What does not come back. On the computer: its own removal list. On the phone:
	 * the lists of its other computers. `receiveGraph` adds the list of this one.
	 */
	removed: RemovalList;
	/** Only on the phone: what the learner restored from a removal list. */
	restored?: RemovalList;
}

export interface GraphMergeResult {
	lines: GraphLines;
	notes: Carried<NotesSource>[];
	/** The received lines that this device did not take. */
	skipped: SkippedLine[];
	/** What a phone puts in its Trash, because a computer removed it. */
	moved: { lines: GraphLines; notes: Carried<NotesSource>[] };
	/** This device refused a note, or the removal of a note, because of its time. */
	early: boolean;
}

/** Why a line cannot come in now, or null. */
type Problem = Omit<SkippedLine, "kind" | "hash"> | null;
const never = (reason: SkipReason): Problem => ({ reason });
const waitsFor = (...needs: Need[]): Problem => ({ reason: "waiting", needs });
const emptyLines = (): GraphLines => ({ nodes: [], chains: [], coverage: [], checkpoints: [] });

export interface ReceivedGraph extends GraphMergeResult {
	/** The good lines of the other device. The phone gives them to `graphStateAfter`, and it saves `received.removed`. */
	received: WireGraph;
}

/** Parses the graph of the other device and merges it. `skipped` has all lines that this device did not take. */
export function receiveGraph(raw: unknown, own: { lines: GraphLines; notes: readonly Carried<NotesSource>[] }, ctx: GraphMergeContext): ReceivedGraph {
	const { graph, skipped } = parseGraph(raw, ctx.from);
	const removed = { ids: [...ctx.removed.ids, ...graph.removed.ids], notes: [...ctx.removed.notes, ...graph.removed.notes] };
	const merged = mergeGraph(own.lines, own.notes, graph, { ...ctx, removed });
	return { ...merged, skipped: [...skipped, ...merged.skipped], received: graph };
}

/** Adds the received lines after the own lines. A line over the limit of its device stays out. */
function mergeGraph(own: GraphLines, ownNotes: readonly Carried<NotesSource>[], received: WireGraph, ctx: GraphMergeContext): GraphMergeResult {
	const moved = { lines: emptyLines(), notes: [] as Carried<NotesSource>[] };
	const restored = new Set(ctx.restored?.ids);
	const removedIds = new Set(ctx.removed.ids.filter((id) => !restored.has(id)));
	for (const kind of LINE_KINDS) findHashes(own[kind], received[kind]);
	const mine = ctx.from === "computer" ? withLostLines(withoutRemoved(own, removedIds, moved.lines), received, ctx.carrier) : own;
	const skipped: SkippedLine[] = [];
	const intake = new Intake(() => [...LINE_KINDS.flatMap((kind): Marked<object>[] => own[kind]), ...ownNotes], BUDGETS.graph, ctx.carrier);
	const notes = mergeNotes(ownNotes, received.notes, ctx, { moved: moved.notes, skipped, intake });

	const checks = new LineChecks(mine, new Set(notes.map((note) => note.id)), removedIds, ctx);
	const added = emptyLines();
	const take = <K extends LineKind>(kind: K, problemOf: (line: GraphLines[K][number]) => Problem): void => {
		const known = new Set(mine[kind].map((line) => lineHash(kind, line)));
		const add = (line: GraphLines[K][number]) => {
			const hash = lineHash(kind, line);
			if (known.has(hash)) return;
			known.add(hash);
			intake.add(line);
			(added[kind] as Carried<object>[]).push(withHashOf({ ...line, carrier: ctx.carrier }, line));
		};
		for (const line of received[kind] as GraphLines[K]) {
			const hash = lineHash(kind, line);
			if (known.has(hash)) continue;
			const problem = intake.hasPlace(line) ? problemOf(line) : never("full");
			if (problem) skipped.push({ kind, hash, ...problem });
			if (problem?.reason === "renamed") add(checks.renamed(line as GraphChain) as GraphLines[K][number]);
			else if (!problem) add(line);
		}
	};
	take("nodes", (line) => checks.node(line));
	take("chains", (line) => checks.chain(line));
	take("coverage", (line) => checks.coverage(line));
	take("checkpoints", (line) => checks.checkpoint(line));

	const lines = { ...mine };
	for (const kind of LINE_KINDS) (lines[kind] as object[]) = [...mine[kind], ...added[kind]];
	// Only what this device sent now. A false time in the list of another computer must not start a download from this one.
	const last = ctx.now + SYNC_LIMITS.clockAheadMs;
	return { lines, notes, skipped, moved, early: [...received.notes, ...received.removed.notes].some((note) => Date.parse(note.importedAt) > last) };
}

/**
 * A received line that is here already gets the saved hash of the own line. To
 * compare two texts is much faster than a hash on a phone, and it is as exact.
 */
function findHashes(own: readonly object[], received: readonly object[]): void {
	const fresh = received.filter((line) => !hasHash(line));
	if (own.length === 0 || fresh.length === 0) return;
	const texts = new Map(own.map((line) => [lineText(line), line]));
	for (const line of fresh) {
		const same = texts.get(lineText(line));
		if (same) withHashOf(line, same);
	}
}

/** The id that only one argument can have. */
const contentId = ({ premises, conclusion }: GraphChain): string => `arg_${sha256Hex(chainKey(premises, conclusion))}`;

/** The checks of one received line. A good node line makes its idea known for the next lines. */
class LineChecks {
	private readonly ideas: Set<string>;
	/** The premises and the conclusion of each argument id. */
	private readonly arguments: Map<string, string>;
	private readonly notes: ReadonlySet<string>;
	private readonly removed: ReadonlySet<string>;
	private readonly ctx: GraphMergeContext;
	private readonly families = new Map<string, FamilyEvidence | undefined>();

	constructor(mine: GraphLines, notes: ReadonlySet<string>, removed: ReadonlySet<string>, ctx: GraphMergeContext) {
		this.ideas = new Set(mine.nodes.map((line) => line.id));
		this.arguments = new Map(mine.chains.map((line) => [line.id, chainKey(line.premises, line.conclusion)]));
		this.notes = notes;
		this.removed = removed;
		this.ctx = ctx;
	}

	node(line: GraphNode): Problem {
		if (this.removed.has(line.id)) return never("removed");
		const problem = this.evidence(line, line.aliases.length > 0 || this.ideas.has(line.id));
		if (!problem) this.ideas.add(line.id);
		return problem;
	}

	chain(line: GraphChain): Problem {
		const ideas = [...line.premises, line.conclusion];
		if (this.removed.has(line.id) || ideas.some((id) => this.removed.has(id))) return never("removed");
		if (new Set(ideas).size !== ideas.length) return never("circle");
		const missing = ideas.find((id) => !this.ideas.has(id));
		if (missing !== undefined) return waitsFor({ kind: "idea", id: missing });
		const problem = this.evidence(line, true);
		if (problem) return problem;
		// A false long id could take the place of a true argument.
		if (isContentId(line.id) && line.id !== contentId(line)) return never("shape");
		const id = this.freeId(line);
		if (this.removed.has(id)) return never("removed");
		this.arguments.set(id, chainKey(line.premises, line.conclusion));
		return id === line.id ? null : never("renamed");
	}

	/** The line with its new id. */
	renamed = (line: GraphChain): GraphChain => ({ ...line, id: this.freeId(line) });

	/**
	 * Two arguments with one id: the delete of the false one would also delete the
	 * real one. Thus the second one gets the hash of its content as its id. It is
	 * the same on each device, and no other argument can have it.
	 */
	private freeId(line: GraphChain): string {
		const key = chainKey(line.premises, line.conclusion);
		return (this.arguments.get(line.id) ?? key) === key ? line.id : contentId(line);
	}

	coverage(line: CoverageEntry): Problem {
		if (this.ctx.from === "computer") return null;
		const family = this.family(line.chatId);
		if (!family) return waitsFor({ kind: "family", id: line.chatId });
		return family.phoneFingerprints.has(line.fp) ? null : waitsFor({ kind: "fingerprint", family: line.chatId, id: line.fp });
	}

	/** An old line for a complete lesson. A phone cannot mark a lesson of the computer as done. */
	checkpoint(line: SessionCheckpoint): Problem {
		if (this.ctx.from === "computer") return null;
		if (!isNoteId(line.chatId)) return never("evidence");
		return this.notes.has(line.chatId) ? null : waitsFor({ kind: "note", id: line.chatId });
	}

	/**
	 * The provenance rules for a phone. One good point is sufficient: an old phone
	 * delete has no message ids, so the computer cannot check the other points.
	 * The delete code makes lines with no provenance.
	 */
	private evidence({ provenance }: { provenance: ProvenancePoint[] }, mustHaveIt: boolean): Problem {
		if (this.ctx.from === "computer") return null;
		if (provenance.length === 0) return mustHaveIt ? never("evidence") : null;
		const needs: Need[] = [];
		for (const point of provenance) {
			const problem = this.point(point);
			if (!problem) return null;
			needs.push(...(problem.needs ?? []));
		}
		return needs.length > 0 ? waitsFor(...needs) : never("evidence");
	}
	private point({ chatId, messageId }: ProvenancePoint): Problem {
		if (isNoteId(chatId)) {
			if (!this.notes.has(chatId)) return waitsFor({ kind: "note", id: chatId });
			return messageId === "" ? null : never("evidence");
		}
		const family = this.family(chatId);
		if (!family) return waitsFor({ kind: "family", id: chatId });
		// The apps also save arguments with an empty message id.
		return messageId === "" || family.messageIds.has(messageId) ? null : waitsFor({ kind: "message", family: chatId, id: messageId });
	}
	private family(id: string): FamilyEvidence | undefined {
		if (!this.families.has(id)) {
			const family = this.ctx.familyOf(id);
			this.families.set(id, family && familyEvidence(family));
		}
		return this.families.get(id);
	}
}

/** The own lines of a phone without the removed ideas. `moved` gets the others, for the Trash. */
function withoutRemoved(own: GraphLines, removed: ReadonlySet<string>, moved: GraphLines): GraphLines {
	const isGone = { nodes: (line: GraphNode) => removed.has(line.id), chains: (line: GraphChain) => [line.id, line.conclusion, ...line.premises].some((id) => removed.has(id)) };
	moved.nodes = own.nodes.filter(isGone.nodes);
	moved.chains = own.chains.filter(isGone.chains);
	return { ...own, nodes: own.nodes.filter((line) => !isGone.nodes(line)), chains: own.chains.filter((line) => !isGone.chains(line)) };
}

/**
 * A computer can erase its own lines, when a lesson leaves its Trash. The phone
 * gives them back, for a "Restore". The line keeps the mark of the computer, so
 * it never counts as a line of the learner here. When the computer had no place
 * for all lines, a missing line does not show that it was erased.
 */
function withLostLines(own: GraphLines, received: WireGraph, carrier: string): GraphLines {
	if (received.cut) return own;
	const lines = { ...own };
	for (const kind of LINE_KINDS) {
		const theirs = new Set(received[kind].map((line) => lineHash(kind, line)));
		const isLost = (line: Carried<object>) => line.carrier === carrier && !line.sendBack && !theirs.has(lineHash(kind, line));
		(lines[kind] as object[]) = (own[kind] as Carried<object>[]).map((line) => (isLost(line) ? withHashOf({ ...line, sendBack: true as const }, line) : line));
	}
	return lines;
}

/** The union of the notes. A new import of the same file has a later time and stays. */
function mergeNotes(own: readonly Carried<NotesSource>[], received: readonly Marked<WireNote>[], ctx: GraphMergeContext, { moved, skipped, intake }: { moved: Carried<NotesSource>[]; skipped: SkippedLine[]; intake: Intake }): Carried<NotesSource>[] {
	// A time in the future would hide each later import after a delete.
	const last = ctx.now + SYNC_LIMITS.clockAheadMs;
	const latest = (notes: RemovalList["notes"] = []) => {
		const times = new Map<string, number>();
		for (const { id, importedAt } of notes) if (Date.parse(importedAt) <= last) times.set(id, Math.max(times.get(id) ?? 0, Date.parse(importedAt)));
		return times;
	};
	const [removed, restored] = [latest(ctx.removed.notes), latest(ctx.restored?.notes)];
	const isGone = ({ id, importedAt }: WireNote) => {
		const until = removed.get(id) ?? Number.NEGATIVE_INFINITY;
		return Date.parse(importedAt) <= until && until > (restored.get(id) ?? Number.NEGATIVE_INFINITY);
	};
	const out = new Map<string, Carried<NotesSource>>();
	for (const note of own) {
		if (ctx.from === "computer" && isGone(note)) moved.push(note);
		else out.set(note.id, note);
	}
	for (const note of received) {
		const known = out.get(note.id);
		const skip = (reason: SkipReason) => skipped.push({ kind: "notes", hash: lineHash("notes", note), reason });
		if (isGone(note)) skip("removed");
		else if (Date.parse(note.importedAt) > last) skip("future");
		else if (!known) {
			if (intake.take(note)) out.set(note.id, { ...note, carrier: ctx.carrier });
			else skip("full");
		}
		// The path stays on its own device.
		else if (Date.parse(note.importedAt) > Date.parse(known.importedAt)) out.set(note.id, { ...known, importedAt: note.importedAt });
	}
	return [...out.values()];
}
