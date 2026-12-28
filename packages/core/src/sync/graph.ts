/**
 * The knowledge graph in a sync (ADR 0005, sections 4 and 6). Pure functions.
 *
 * A merge only adds lines. It never erases a line of this device. A deleted
 * lesson and a redundant argument only hide ideas: `graphView` calculates what
 * the learner sees.
 */
import type { CoverageEntry, GraphChain, GraphNode, NotesSource, ProvenancePoint, SessionCheckpoint } from "../contracts/graph.ts";
import { chainKey, simplifyChains } from "../graph.ts";
import { withoutEvidence } from "../graph-deletion.ts";
import type { LhMessage } from "../native-messages.ts";
import { coverageSlots } from "../coverage.ts";
import { hashOf, hashOfSet } from "./hash.ts";
import { isNoteId } from "./ids.ts";
import { SYNC_LIMITS } from "./limits.ts";
import { SyncRefusal, type DeviceKind, type SyncFamily } from "./types.ts";

/** A line from another device keeps the id of the device that sent it. It is not in the hash. */
export type Carried<T> = T & { carrier?: string };

export interface GraphLines {
	nodes: Carried<GraphNode>[];
	chains: Carried<GraphChain>[];
	coverage: Carried<CoverageEntry>[];
	checkpoints: Carried<SessionCheckpoint>[];
}
export type LineKind = keyof GraphLines;
const KINDS: readonly LineKind[] = ["nodes", "chains", "coverage", "checkpoints"];

/** An imported note, as it travels: only its file name, with no folder. */
export type WireNote = Pick<NotesSource, "id" | "filePath" | "importedAt">;

/** What the learner deleted alone on the computer. Only a computer sends it. */
export interface RemovalList {
	/** Ids of ideas and of arguments. */
	ids: string[];
	notes: Pick<NotesSource, "id" | "importedAt">[];
}

export interface WireGraph extends GraphLines {
	notes: WireNote[];
	removed: RemovalList;
}

/** What a skipped line waits for. A line with no need can never pass. */
export type Need = { kind: "family" | "note" | "idea"; id: string } | { kind: "message" | "fingerprint"; family: string; id: string };
export interface SkippedLine {
	hash: string;
	needs?: Need;
}

// ─── Hashes and the wire ─────────────────────────────────────────────────────

/** The same line has the same hash on each device. The device that sent it is not in the hash. */
export const lineHash = (kind: LineKind | "notes", line: object): string => hashOf([kind, { ...line, carrier: undefined }]);

/** The hash of all lines, notes and removals of a device. The order does not matter. */
export function graphHash(graph: WireGraph): string {
	const lines = KINDS.flatMap((kind) => graph[kind].map((line) => lineHash(kind, line)));
	const notes = graph.notes.map((note) => lineHash("notes", note));
	return hashOf([hashOfSet(lines), hashOfSet(notes), hashOfSet(graph.removed.ids), hashOfSet(graph.removed.notes.map((n) => `${n.id} ${n.importedAt}`))]);
}

/** The last part of a path of macOS, Linux or Windows. */
const fileNameOf = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? "note";
export const wireNote = ({ id, filePath, importedAt }: NotesSource): WireNote => ({ id, filePath: fileNameOf(filePath), importedAt });

const withoutCarrier = <T extends object>({ carrier: _carrier, ...line }: Carried<T>): T => line as unknown as T;

/**
 * What a device sends. A phone gives `to`: a computer never gets its own lines
 * back. A phone sends no removals.
 */
export function wireGraph(lines: GraphLines, notes: readonly NotesSource[], removed: RemovalList = { ids: [], notes: [] }, to?: string): WireGraph {
	const own = <T extends object>(list: readonly Carried<T>[]): T[] => list.filter((line) => to === undefined || line.carrier !== to).map((line) => withoutCarrier<T>(line));
	return { nodes: own(lines.nodes), chains: own(lines.chains), coverage: own(lines.coverage), checkpoints: own(lines.checkpoints), notes: notes.map(wireNote), removed };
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

// ─── The merge ───────────────────────────────────────────────────────────────

/** What a device knows of a lesson, for the checks of the lines from a phone. */
export interface FamilyEvidence {
	/** The messages in the lessons, in the Trash and in the delete records. */
	messageIds: ReadonlySet<string>;
	/** The coverage fingerprints of the messages with `madeOn: "phone"`. */
	phoneFingerprints: ReadonlySet<string>;
}
export function familyEvidence(family: SyncFamily): FamilyEvidence {
	const lists = [...family.versions, ...family.trash.map((entry) => entry.version)].map((version) => version.messages);
	const isFromPhone = (m: LhMessage) => m.madeOn === "phone";
	return {
		messageIds: new Set([...lists.flat().map((m) => m.id), ...family.deletes.flatMap((record) => record.messageIds)]),
		phoneFingerprints: new Set(lists.flatMap((messages) => coverageSlots(messages).filter((slot) => slot.tokens > 0 && isFromPhone(slot.message)).map((slot) => slot.fp))),
	};
}

export interface GraphMergeContext {
	/** The kind of the device that sent the lines. The strict rules apply to a phone. */
	from: DeviceKind;
	/** The id of the device that sent the lines. */
	carrier: string;
	now: number;
	familyOf: (id: string) => FamilyEvidence | undefined;
	/**
	 * What does not come back. On the computer: its own removal list. On the phone:
	 * the lists of all its computers, without the ids that the learner restored.
	 */
	removed: RemovalList;
}

export interface GraphMergeResult {
	lines: GraphLines;
	notes: NotesSource[];
	/** The received lines that this device did not take. */
	skipped: SkippedLine[];
	/** What a phone puts in its Trash, because a computer removed it. */
	moved: { lines: GraphLines; notes: NotesSource[] };
}

const NEVER = Symbol("a line that can never pass");
type Problem = Need | typeof NEVER | null;
const emptyLines = (): GraphLines => ({ nodes: [], chains: [], coverage: [], checkpoints: [] });

/** Adds the received lines after the own lines. It throws only when there are too many lines. */
export function mergeGraph(own: GraphLines, ownNotes: readonly NotesSource[], received: WireGraph, ctx: GraphMergeContext): GraphMergeResult {
	const moved = { lines: emptyLines(), notes: [] as NotesSource[] };
	const removedIds = new Set(ctx.removed.ids);
	const mine = ctx.from === "computer" ? withoutLostMarks(withoutRemoved(own, removedIds, moved.lines), received, ctx.carrier) : own;
	const skipped: SkippedLine[] = [];
	const notes = mergeNotes(ownNotes, received.notes, ctx, moved.notes, skipped);

	const checks = new LineChecks(mine, new Set(notes.map((note) => note.id)), removedIds, ctx);
	const added = emptyLines();
	const take = <K extends LineKind>(kind: K, known: Set<string>, problemOf: (line: GraphLines[K][number]) => Problem): void => {
		for (const line of received[kind] as GraphLines[K]) {
			const hash = lineHash(kind, line);
			if (known.has(hash)) continue;
			const problem = problemOf(line);
			if (problem === NEVER) skipped.push({ hash });
			else if (problem) skipped.push({ hash, needs: problem });
			else {
				known.add(hash);
				(added[kind] as Carried<object>[]).push({ ...line, carrier: ctx.carrier });
			}
		}
	};
	const hashes = (kind: LineKind) => new Set(mine[kind].map((line) => lineHash(kind, line)));
	take("nodes", hashes("nodes"), (line) => checks.node(line));
	take("chains", hashes("chains"), (line) => checks.chain(line));
	take("coverage", hashes("coverage"), (line) => checks.coverage(line));
	take("checkpoints", hashes("checkpoints"), (line) => checks.checkpoint(line));

	const deep = tooDeep(mine.chains, added.chains);
	for (const line of deep) skipped.push({ hash: lineHash("chains", line) });
	added.chains = added.chains.filter((line) => !deep.has(line));

	const lines = { ...mine };
	for (const kind of KINDS) (lines[kind] as object[]) = [...mine[kind], ...added[kind]];
	const carried = KINDS.reduce((count, kind) => count + lines[kind].filter((line) => line.carrier === ctx.carrier).length, 0);
	if (carried > SYNC_LIMITS.graphLines) throw new SyncRefusal("too-many");
	return { lines, notes, skipped, moved };
}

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
		if (this.removed.has(line.id)) return NEVER;
		const problem = this.evidence(line, line.aliases.length > 0 || this.ideas.has(line.id));
		if (!problem) this.ideas.add(line.id);
		return problem;
	}

	chain(line: GraphChain): Problem {
		const ideas = [...line.premises, line.conclusion];
		if (this.removed.has(line.id) || ideas.some((id) => this.removed.has(id))) return NEVER;
		if (new Set(ideas).size !== ideas.length) return NEVER;
		// Two arguments with one id: the delete of the false one also deletes the real one.
		const key = chainKey(line.premises, line.conclusion);
		if ((this.arguments.get(line.id) ?? key) !== key) return NEVER;
		const missing = ideas.find((id) => !this.ideas.has(id));
		if (missing !== undefined) return { kind: "idea", id: missing };
		const problem = this.evidence(line, true);
		if (!problem) this.arguments.set(line.id, key);
		return problem;
	}

	coverage(line: CoverageEntry): Problem {
		if (this.ctx.from === "computer") return null;
		const family = this.family(line.chatId);
		if (!family) return { kind: "family", id: line.chatId };
		return family.phoneFingerprints.has(line.fp) ? null : { kind: "fingerprint", family: line.chatId, id: line.fp };
	}

	/** An old line for a complete lesson. A phone cannot mark a lesson of the computer as done. */
	checkpoint(line: SessionCheckpoint): Problem {
		if (this.ctx.from === "computer") return null;
		if (!isNoteId(line.chatId)) return NEVER;
		return this.notes.has(line.chatId) ? null : { kind: "note", id: line.chatId };
	}

	/** The provenance rules for a phone. The delete code makes lines with no provenance. */
	private evidence({ provenance }: { provenance: ProvenancePoint[] }, mustHaveIt: boolean): Problem {
		if (this.ctx.from === "computer") return null;
		if (provenance.length === 0) return mustHaveIt ? NEVER : null;
		for (const { chatId, messageId } of provenance) {
			if (isNoteId(chatId)) {
				if (!this.notes.has(chatId)) return { kind: "note", id: chatId };
				if (messageId !== "") return NEVER;
				continue;
			}
			const family = this.family(chatId);
			if (!family) return { kind: "family", id: chatId };
			// The apps also save arguments with an empty message id.
			if (messageId !== "" && !family.messageIds.has(messageId)) return { kind: "message", family: chatId, id: messageId };
		}
		return null;
	}
	private family(id: string): FamilyEvidence | undefined {
		if (!this.families.has(id)) this.families.set(id, this.ctx.familyOf(id));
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
 * A computer can erase its own lines, when a lesson leaves its Trash. Then its
 * mark goes away here, so the phone sends the lines back after a "Restore".
 */
function withoutLostMarks(own: GraphLines, received: WireGraph, carrier: string): GraphLines {
	const lines = { ...own };
	for (const kind of KINDS) {
		const theirs = new Set(received[kind].map((line) => lineHash(kind, line)));
		(lines[kind] as object[]) = (own[kind] as Carried<object>[]).map((line) => (line.carrier === carrier && !theirs.has(lineHash(kind, line)) ? withoutCarrier(line) : line));
	}
	return lines;
}

/** The union of the notes. A new import of the same file has a later time and stays. */
function mergeNotes(own: readonly NotesSource[], received: readonly WireNote[], ctx: GraphMergeContext, moved: NotesSource[], skipped: SkippedLine[]): NotesSource[] {
	const removed = new Map(ctx.removed.notes.map((note) => [note.id, Date.parse(note.importedAt)]));
	const isGone = (note: WireNote) => Date.parse(note.importedAt) <= (removed.get(note.id) ?? Number.NEGATIVE_INFINITY);
	const out = new Map<string, NotesSource>();
	for (const note of own) {
		if (ctx.from === "computer" && isGone(note)) moved.push(note);
		else out.set(note.id, note);
	}
	for (const note of received) {
		const known = out.get(note.id);
		// A time in the future would hide each later import after a delete.
		if (isGone(note) || Date.parse(note.importedAt) > ctx.now + SYNC_LIMITS.clockAheadMs) skipped.push({ hash: lineHash("notes", note) });
		else if (!known) out.set(note.id, note);
		// The path stays on its own device.
		else if (Date.parse(note.importedAt) > Date.parse(known.importedAt)) out.set(note.id, { ...known, importedAt: note.importedAt });
	}
	return [...out.values()];
}

// ─── The depth ───────────────────────────────────────────────────────────────

/** The received arguments on a path with too many arguments. The own lines have no limit. */
function tooDeep<C extends GraphChain>(own: readonly GraphChain[], received: readonly C[]): Set<C> {
	const links = new Map<string, Set<string>>();
	const back = new Map<string, Set<string>>();
	const link = (map: Map<string, Set<string>>, from: string, to: string) => {
		const set = map.get(from);
		if (set) set.add(to);
		else map.set(from, new Set([to]));
	};
	for (const { premises, conclusion } of [...own, ...received])
		for (const premise of premises) {
			link(links, premise, conclusion);
			link(back, conclusion, premise);
		}
	const { groupOf, groups } = groupsOf(links);
	/** The most ideas on a path that ends in each group. `order` has each group after the ones before it. */
	const longestTo = (order: readonly number[], before: ReadonlyMap<string, ReadonlySet<string>>) => {
		const length = new Map<number, number>();
		for (const group of order) {
			let most = 0;
			for (const idea of groups[group]!)
				for (const other of before.get(idea) ?? []) if (groupOf.get(other) !== group) most = Math.max(most, length.get(groupOf.get(other)!)!);
			length.set(group, most + groups[group]!.length);
		}
		return length;
	};
	// Tarjan completes a conclusion before its premises.
	const fromConclusions = groups.map((_, i) => i);
	const from = longestTo(fromConclusions, links);
	const to = longestTo(fromConclusions.reverse(), back);
	const ideasThrough = (premise: string, conclusion: string) => {
		const [a, b] = [groupOf.get(premise)!, groupOf.get(conclusion)!];
		return a === b ? to.get(a)! + from.get(a)! - groups[a]!.length : to.get(a)! + from.get(b)!;
	};
	return new Set(received.filter((line) => line.premises.some((premise) => ideasThrough(premise, line.conclusion) - 1 > SYNC_LIMITS.chainDepth)));
}

/** The groups of ideas in a circle (Tarjan, with no recursion). An idea in no circle is a group of one. */
function groupsOf(links: ReadonlyMap<string, ReadonlySet<string>>): { groupOf: Map<string, number>; groups: string[][] } {
	const index = new Map<string, number>();
	const low = new Map<string, number>();
	const groupOf = new Map<string, number>();
	const groups: string[][] = [];
	const open: string[] = [];
	const visit = (start: string) => {
		const path = [{ idea: start, next: (links.get(start) ?? new Set<string>()).values() }];
		index.set(start, index.size);
		low.set(start, index.get(start)!);
		open.push(start);
		while (path.length > 0) {
			const { idea, next } = path.at(-1)!;
			const step = next.next();
			if (!step.done) {
				const to = step.value;
				if (!index.has(to)) {
					index.set(to, index.size);
					low.set(to, index.get(to)!);
					open.push(to);
					path.push({ idea: to, next: (links.get(to) ?? new Set<string>()).values() });
				} else if (!groupOf.has(to)) low.set(idea, Math.min(low.get(idea)!, index.get(to)!));
				continue;
			}
			path.pop();
			const parent = path.at(-1)?.idea;
			if (parent !== undefined) low.set(parent, Math.min(low.get(parent)!, low.get(idea)!));
			if (low.get(idea) !== index.get(idea)) continue;
			const members = open.splice(open.lastIndexOf(idea));
			for (const member of members) groupOf.set(member, groups.length);
			groups.push(members);
		}
	};
	for (const [from, tos] of links) for (const idea of [from, ...tos]) if (!index.has(idea)) visit(idea);
	return { groupOf, groups };
}

// ─── When to send and when to get the graph ──────────────────────────────────

/** What the phone saves after a complete graph sync with a computer. */
export interface GraphSyncState {
	/** The hash of the lines that the phone had for this computer. */
	mine: string;
	/** The graph hash of the computer. */
	theirs: string;
	skipped: SkippedLine[];
}

/**
 * The lines that the phone sends now, or null. `isThere` says whether the
 * computer has what a skipped line waited for. Thus a line that always fails
 * starts no transfer.
 */
export function graphToSend(mine: WireGraph, saved: GraphSyncState | null, isThere: (need: Need) => boolean): WireGraph | null {
	if (!saved) return mine;
	const canPass = ({ needs }: SkippedLine) => needs !== undefined && isThere(needs);
	if (graphHash(mine) === saved.mine && !saved.skipped.some(canPass)) return null;
	const waiting = new Set(saved.skipped.filter((line) => !canPass(line)).map((line) => line.hash));
	const some = <T extends object>(kind: LineKind | "notes", list: readonly T[]): T[] => list.filter((line) => !waiting.has(lineHash(kind, line)));
	return { ...mine, nodes: some("nodes", mine.nodes), chains: some("chains", mine.chains), coverage: some("coverage", mine.coverage), checkpoints: some("checkpoints", mine.checkpoints), notes: some("notes", mine.notes) };
}
const hashesOf = (graph: WireGraph): Set<string> => new Set([...KINDS.flatMap((kind) => graph[kind].map((line) => lineHash(kind, line))), ...graph.notes.map((note) => lineHash("notes", note))]);

/** What the computer gave in one sync. */
export interface GraphAnswer {
	skipped: readonly SkippedLine[];
	hash: string;
	/** The complete graph of the computer, when the phone got it. */
	graph?: WireGraph;
}
/**
 * The state after a complete sync. `sent` is the result of `graphToSend`. When
 * the computer does not have a line any more, the next sync sends it again.
 */
export function graphStateAfter(mine: WireGraph, saved: GraphSyncState | null, sent: WireGraph | null, { skipped, hash, graph }: GraphAnswer): GraphSyncState {
	const again = sent ? hashesOf(sent) : new Set<string>();
	// A line that the phone does not have any more waits for nothing. A file can have the same line two times.
	const own = hashesOf(mine);
	const waiting = [...new Map([...(saved?.skipped ?? []).filter((line) => !again.has(line.hash)), ...skipped].filter((line) => own.has(line.hash)).map((line) => [line.hash, line])).values()];
	const theirs = graph && new Set([...hashesOf(graph), ...waiting.map((line) => line.hash)]);
	const isComplete = !theirs || [...hashesOf({ ...mine, notes: [] })].every((line) => theirs.has(line));
	return { mine: isComplete ? graphHash(mine) : "", theirs: hash, skipped: waiting };
}
/** After `eraseHidden` on the phone. The next sync gets the graph again, because "Restore" can need the lines. */
export const graphStateAfterErase = (saved: GraphSyncState): GraphSyncState => ({ ...saved, theirs: "" });
/** The phone gets the graph only when the hash of the computer changed. */
export const mustGetGraph = (saved: GraphSyncState | null, theirs: string): boolean => saved?.theirs !== theirs;

// ─── What the learner sees ───────────────────────────────────────────────────

/**
 * Says whether a point is evidence only from deleted messages (section 4). A
 * record hides ideas only when it covers a version that this device has or had.
 */
export function hiddenEvidence(familyOf: (id: string) => SyncFamily | undefined): (point: ProvenancePoint) => boolean {
	const families = new Map<string, { live: Set<string>; deleted: Set<string>; none: boolean } | null>();
	const read = (id: string) => {
		const family = familyOf(id);
		const records = family?.deletes.filter((record) => record.held && !record.cancelled && record.mode === "delete-nodes") ?? [];
		if (!family || records.length === 0) return null;
		const live = new Set(family.versions.flatMap((version) => version.messages.map((m) => m.id)));
		return { live, deleted: new Set(records.flatMap((record) => record.messageIds)), none: family.versions.length === 0 };
	};
	return ({ chatId, messageId }) => {
		let family = families.get(chatId);
		if (family === undefined) families.set(chatId, (family = read(chatId)));
		if (!family) return false;
		return messageId === "" ? family.none : family.deleted.has(messageId) && !family.live.has(messageId);
	};
}

export interface GraphView {
	nodes: Carried<GraphNode>[];
	chains: Carried<GraphChain>[];
	/** For the notice: how many ideas the deleted lessons hide. */
	hiddenIdeas: number;
}
/** The lines that the app shows. It changes no file. First the deleted lessons, then the redundant arguments. */
export function graphView(lines: Pick<GraphLines, "nodes" | "chains">, isHidden: (point: ProvenancePoint) => boolean): GraphView {
	const { nodes, chains, deadNodes } = withoutEvidence(lines.nodes, lines.chains, isHidden);
	return { nodes, chains: simplifyChains(chains), hiddenIdeas: deadNodes.size };
}

/**
 * When a version leaves the Trash, its hidden lines leave the files. Evidence of
 * a version that is still in the Trash stays, because "Restore" needs it. The
 * phone then uses `graphStateAfterErase` for each computer.
 */
export function eraseHidden(lines: GraphLines, familyOf: (id: string) => SyncFamily | undefined): GraphLines {
	const isHidden = hiddenEvidence(familyOf);
	const trashed = (point: ProvenancePoint) => familyOf(point.chatId)?.trash.some(({ version }) => point.messageId === "" || version.messages.some((m) => m.id === point.messageId)) ?? false;
	const { nodes, chains } = withoutEvidence(lines.nodes, lines.chains, (point) => isHidden(point) && !trashed(point));
	const isGone = (id: string) => {
		const family = familyOf(id);
		return family !== undefined && family.versions.length === 0 && family.trash.length === 0 && family.deletes.some((record) => record.held && !record.cancelled);
	};
	return { nodes, chains, coverage: lines.coverage.filter((line) => !isGone(line.chatId)), checkpoints: lines.checkpoints.filter((line) => !isGone(line.chatId)) };
}
