/**
 * When the phone sends and gets the graph (ADR 0005, section 6). A line that
 * always fails must start no transfer. Thus the phone saves what each skipped
 * line waited for, and it tries the line again only after a change of that.
 */
import { familyEvidence, graphHash, LINE_KINDS, lineHash, type FamilyEvidence, type GraphLines, type LineKind, type Need, type SkippedLine, type WireGraph } from "./graph-lines.ts";
import type { ReceivedGraph } from "./graph-merge.ts";
import { hashOf } from "./hash.ts";
import { familyHash } from "./lesson.ts";
import { canTryAgain, dayOf } from "./settled.ts";
import type { SyncFamily } from "./types.ts";

/** A skipped line as the phone saves it. */
export interface WaitingLine extends SkippedLine {
	/** What the computer had when it skipped the line. The phone sends the line again only when this is different. */
	tried?: string;
}

/** What the phone saves after a complete graph sync with a computer. It is JSON. */
export interface GraphSyncState {
	/** The hash of the lines that the phone had for this computer. */
	mine: string;
	/** The graph hash of the computer. */
	theirs: string;
	skipped: WaitingLine[];
	/** The day of the last download. It is there only when the phone refused a time in it. */
	triedOn?: number;
}

/**
 * The families that are equal on the two devices: `familyHash` here is the hash
 * in the manifest of the computer. Undefined for each other family.
 */
export type AgreedFamilies = (id: string) => SyncFamily | undefined;

/**
 * Says what the computer has now for each waiting line, or null when it does not
 * have the thing. It uses only the families that are equal on the two devices.
 */
function availability(mine: WireGraph, saved: readonly WaitingLine[], agreed: AgreedFamilies, time: number): { thingFor: (line: WaitingLine) => string | null; linesFor: (line: WaitingLine) => string[] } {
	const families = new Map<string, { hash: string; evidence: FamilyEvidence } | null>();
	const familyOf = (id: string) => {
		let known = families.get(id);
		if (known === undefined) {
			const family = agreed(id);
			families.set(id, (known = family ? { hash: familyHash(family), evidence: familyEvidence(family) } : null));
		}
		return known;
	};
	const waiting = new Map(saved.map((line) => [line.hash, line]));
	const canPass = (hash: string): boolean => {
		const line = waiting.get(hash);
		if (!line) return true;
		const now = thingFor(line);
		return now !== null && now !== line.tried;
	};
	/** The lines of an idea or a note that the computer has or can take now. No loop: they never wait for an idea. */
	const goodLines = (kind: "nodes" | "notes", id: string): string[] => (byId.get(`${kind} ${id}`) ?? []).filter(canPass).sort();
	const lines = (kind: "nodes" | "notes", id: string): string | null => {
		const good = goodLines(kind, id);
		return good.length > 0 ? hashOf(good) : null;
	};
	const byId = new Map<string, string[]>();
	for (const kind of ["nodes", "notes"] as const)
		for (const line of mine[kind]) {
			const key = `${kind} ${line.id}`;
			const list = byId.get(key);
			if (list) list.push(lineHash(kind, line));
			else byId.set(key, [lineHash(kind, line)]);
		}
	const stateOf = (need: Need): string | null => {
		if (need.kind === "family") return familyOf(need.id)?.hash ?? null;
		if (need.kind === "idea") return lines("nodes", need.id);
		if (need.kind === "note") return lines("notes", need.id);
		const family = familyOf(need.family);
		const has = need.kind === "message" ? family?.evidence.messageIds : family?.evidence.phoneFingerprints;
		return has?.has(need.id) ? family!.hash : null;
	};
	function thingFor({ reason, needs = [] }: WaitingLine): string | null {
		// A clock was wrong. No device can say when it is correct, so the phone tries one time on each day.
		if (reason === "future") return `day ${dayOf(time)}`;
		const states = needs.map(stateOf);
		return states.some((state) => state !== null) ? hashOf(states) : null;
	}
	const linesFor = ({ needs = [] }: WaitingLine) => needs.flatMap((need) => (need.kind === "idea" ? goodLines("nodes", need.id) : need.kind === "note" ? goodLines("notes", need.id) : []));
	return { thingFor, linesFor };
}

const hashesOf = (graph: WireGraph): Set<string> => new Set([...LINE_KINDS.flatMap((kind) => graph[kind].map((line) => lineHash(kind, line))), ...graph.notes.map((note) => lineHash("notes", note))]);

/**
 * The lines that the phone sends now, or null. `time` is the clock of the phone. When the own lines did not change,
 * it sends only the skipped lines that can pass now.
 */
export function graphToSend(mine: WireGraph, saved: GraphSyncState | null, agreed: AgreedFamilies, time: number): WireGraph | null {
	if (!saved) return mine;
	const { thingFor } = availability(mine, saved.skipped, agreed, time);
	const passes = (line: WaitingLine) => {
		const now = thingFor(line);
		return now !== null && now !== line.tried;
	};
	const [ready, waiting] = [new Set<string>(), new Set<string>()];
	for (const line of saved.skipped) (passes(line) ? ready : waiting).add(line.hash);
	const isSame = graphHash(mine) === saved.mine;
	if (isSame && ready.size === 0) return null;
	const some = <T extends object>(kind: LineKind | "notes", list: readonly T[]): T[] =>
		list.filter((line) => (isSame ? ready.has(lineHash(kind, line)) : !waiting.has(lineHash(kind, line))));
	const lines: GraphLines = { nodes: some("nodes", mine.nodes), chains: some("chains", mine.chains), coverage: some("coverage", mine.coverage), checkpoints: some("checkpoints", mine.checkpoints) };
	return { ...mine, ...lines, notes: some("notes", mine.notes) };
}

/** What the computer gave in one sync. */
export interface GraphAnswer {
	skipped: readonly SkippedLine[];
	hash: string;
	/** The result of `receiveGraph`, when the phone got the graph of the computer. */
	got?: Pick<ReceivedGraph, "received" | "early">;
}
/**
 * The state after a complete sync. `sent` is the result of `graphToSend`. When
 * the computer does not have a line any more, the next sync sends it again.
 *
 * The computer can lose an idea when it empties its Trash. It then refuses an
 * argument for an idea that the phone did not send in this request. That is no
 * try: the next sync sends the idea and the argument together.
 */
export function graphStateAfter(mine: WireGraph, saved: GraphSyncState | null, sent: WireGraph | null, { skipped, hash, got }: GraphAnswer, agreed: AgreedFamilies, time: number): GraphSyncState {
	const again = sent ? hashesOf(sent) : new Set<string>();
	// A line that the phone does not have any more waits for nothing. A file can have the same line two times.
	const own = hashesOf(mine);
	const kept: WaitingLine[] = (saved?.skipped ?? []).filter((line) => !again.has(line.hash));
	let waiting = [...new Map([...kept, ...skipped].filter((line) => own.has(line.hash)).map((line) => [line.hash, line])).values()];
	// An argument waits for an idea, and an idea waits for a note. Thus the notes come first.
	let isLost = false;
	for (const kinds of [["notes"], ["nodes"], ["chains", "coverage", "checkpoints"]]) {
		const { thingFor, linesFor } = availability(mine, waiting, agreed, time);
		waiting = waiting.map((line) => {
			if (!again.has(line.hash) || !kinds.includes(line.kind)) return line;
			if (linesFor(line).some((hash) => !again.has(hash))) {
				isLost = true;
				return line;
			}
			const now = thingFor(line);
			return now === null ? line : { ...line, tried: now };
		});
	}
	const graph = got?.received;
	const theirs = graph && new Set([...hashesOf(graph), ...waiting.map((line) => line.hash)]);
	const isComplete = !isLost && (!theirs || (graph?.cut ?? 0) > 0 || [...hashesOf({ ...mine, notes: [] })].every((line) => theirs.has(line)));
	const triedOn = got ? (got.early ? dayOf(time) : undefined) : saved?.triedOn;
	return { mine: isComplete ? graphHash(mine) : "", theirs: hash, skipped: waiting, ...(triedOn === undefined ? {} : { triedOn }) };
}

/** The phone gets the graph when the hash of the computer changed, or on the next day when it refused a time. */
export const mustGetGraph = (saved: GraphSyncState | null, theirs: string, time: number): boolean => saved?.theirs !== theirs || canTryAgain(saved, time);

/** For error state 28: the lines that the other device did not take. A removed or a renamed line is not an error. */
export function skippedCounts(skipped: readonly SkippedLine[]): { ideas: number; arguments: number; notes: number } {
	const count = (kind: SkippedLine["kind"]) => skipped.filter((line) => line.kind === kind && line.reason !== "removed" && line.reason !== "renamed").length;
	return { ideas: count("nodes"), arguments: count("chains"), notes: count("notes") };
}
