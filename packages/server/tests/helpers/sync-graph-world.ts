/**
 * One phone and two computers with a knowledge graph, on the real functions.
 * The model of ADR 0005 does not cover the graph, so this is its first proof.
 */
import type { CoverageEntry, GraphChain, GraphNode } from "@orbitutor/core/contracts/graph";
import { messageFingerprint } from "@orbitutor/core/coverage";
import { simplifyChains } from "@orbitutor/core/graph";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { emptyTrash, wireDelete } from "@orbitutor/core/sync/deletes";
import { eraseHidden, familyEvidence, graphHash, graphStateAfter, graphStateAfterErase, graphToSend, graphView, hiddenEvidence, lineHash as realLineHash, mergeGraph, mustGetGraph, wireGraph, type GraphLines, type GraphSyncState, type LineKind, type Need, type RemovalList, type WireGraph } from "@orbitutor/core/sync/graph";
import { deleteVersion, mergeFamily, newFamily, restoreVersion } from "@orbitutor/core/sync/lesson";
import { parseFamily, parseGraph } from "@orbitutor/core/sync/parse";
import type { DeviceKind, SyncFamily } from "@orbitutor/core/sync/types";
import { wireVersion } from "@orbitutor/core/sync/version";
import { random } from "./sync-random.ts";
import { clock, iso, NOW, reply, sent, version } from "./sync-records.ts";

export interface GraphDevice {
	name: string;
	kind: DeviceKind;
	families: Map<string, SyncFamily>;
	lines: GraphLines;
	/** The removal list of a computer. */
	removed: RemovalList;
	/** The lists that a phone has, one for each computer. */
	lists: Map<string, RemovalList>;
	states: Map<string, GraphSyncState>;
}
export const newGraphDevice = (name: string, kind: DeviceKind): GraphDevice => ({
	name,
	kind,
	families: new Map(),
	lines: { nodes: [], chains: [], coverage: [], checkpoints: [] },
	removed: { ids: [], notes: [] },
	lists: new Map(),
	states: new Map(),
});

export const node = (id: string, provenance: GraphNode["provenance"], extra: Partial<GraphNode> = {}): GraphNode => ({ id, name: `name ${id}`, statement: `statement ${id}`, aliases: [], provenance, createdAt: iso(1), ...extra });
export const chain = (id: string, premises: string[], conclusion: string, provenance: GraphNode["provenance"]): GraphChain => ({ id, premises, conclusion, provenance, createdAt: iso(1) });
export const coverage = (chatId: string, fp: string): CoverageEntry => ({ chatId, fp, tokens: 1, foldedAt: iso(1) });

/** Each fault is a wrong rule. The random runs must find it. */
export type GraphFault = "erase" | "stop-at-bad" | "own-last" | "no-empty-id" | "phone-removes" | "false-words" | "skip-forever" | "no-unmark" | "no-forget" | "endless";
export const GRAPH_FAULTS: readonly GraphFault[] = ["erase", "stop-at-bad", "own-last", "no-empty-id", "phone-removes", "false-words", "skip-forever", "no-unmark", "endless"];

const hashes = new WeakMap<object, string>();
/** The checks after each step read the same lines again and again. */
const lineHash = (kind: LineKind, line: object): string => {
	const known = hashes.get(line) ?? realLineHash(kind, line);
	hashes.set(line, known);
	return known;
};
const KINDS: readonly LineKind[] = ["nodes", "chains", "coverage", "checkpoints"];
const familyOf = (d: GraphDevice) => (id: string) => d.families.get(id);
export const viewOf = (d: GraphDevice) => graphView(d.lines, hiddenEvidence(familyOf(d)));

export function syncFamily(phone: GraphDevice, computer: GraphDevice, id: string): void {
	const give = (from: GraphDevice, to: GraphDevice) => {
		const family = from.families.get(id);
		if (!family) return;
		const body = sent({ versions: family.versions.map((v) => wireVersion(v, from.kind)), deletes: family.deletes.map(wireDelete) });
		const next = mergeFamily(id, to.families.get(id) ?? null, parseFamily(body, id, from.kind), clock(to.kind)).family;
		if (next) to.families.set(id, next);
	};
	give(phone, computer);
	give(computer, phone);
}

const isThere = (computer: GraphDevice) => (need: Need) => {
	if (need.kind === "idea") return computer.lines.nodes.some((line) => line.id === need.id);
	if (need.kind === "note") return false;
	if (!("family" in need)) return computer.families.has(need.id);
	const family = computer.families.get(need.family);
	if (!family) return false;
	const { messageIds, phoneFingerprints } = familyEvidence(family);
	return (need.kind === "message" ? messageIds : phoneFingerprints).has(need.id);
};

/** One graph sync. It gives the number of transfers. `extra` has false lines in the request. */
export function syncGraph(phone: GraphDevice, computer: GraphDevice, extra: Partial<Record<keyof WireGraph, unknown>> = {}, fault?: GraphFault): number {
	const saved = phone.states.get(computer.name) ?? null;
	const mine = wireGraph(phone.lines, [], undefined, computer.name);
	const isFalse = Object.keys(extra).length > 0;
	let out = graphToSend(mine, saved, fault === "skip-forever" ? () => false : fault === "endless" ? () => true : isThere(computer));
	if (isFalse) out ??= { ...mine, nodes: [], chains: [], coverage: [], checkpoints: [] };
	let skipped: GraphSyncState["skipped"] = [];
	let transfers = 0;
	if (out) {
		transfers++;
		const body: Record<string, unknown> = sent({ ...out });
		for (const [kind, lines] of Object.entries(extra)) body[kind] = Array.isArray(lines) ? [...lines, ...((body[kind] as unknown[] | undefined) ?? [])] : lines;
		const parsed = parseGraph(body, fault === "phone-removes" ? "computer" : "phone");
		const wrongRule = fault === "false-words" || fault === "phone-removes";
		const removed = { ids: [...computer.removed.ids, ...(fault === "phone-removes" ? parsed.graph.removed.ids : [])], notes: [] };
		if (fault === "no-empty-id") {
			const good = (line: { provenance: GraphNode["provenance"] }) => line.provenance.every((point) => point.messageId !== "");
			parsed.graph.chains = parsed.graph.chains.filter(good);
		}
		const result = mergeGraph(computer.lines, [], parsed.graph, { from: wrongRule ? "computer" : "phone", carrier: phone.name, now: NOW, removed, familyOf: (id) => (computer.families.has(id) ? familyEvidence(computer.families.get(id)!) : undefined) });
		skipped = [...parsed.skipped, ...result.skipped];
		if (fault !== "stop-at-bad" || skipped.length === 0) computer.lines = result.lines;
		if (fault === "erase") computer.lines.chains = simplifyChains(computer.lines.chains);
		if (fault === "own-last") computer.lines.nodes = [...computer.lines.nodes].reverse();
	}
	const theirs = wireGraph(computer.lines, [], computer.removed);
	const hash = graphHash(theirs);
	let graph: WireGraph | undefined;
	if (mustGetGraph(saved, hash)) {
		transfers++;
		graph = parseGraph(sent(theirs), "computer").graph;
		phone.lists.set(computer.name, graph.removed);
		const removed = { ids: [...phone.lists.values()].flatMap((list) => list.ids), notes: [] };
		const next = mergeGraph(phone.lines, [], graph, { from: "computer", carrier: computer.name, now: NOW, removed, familyOf: () => undefined }).lines;
		if (fault === "no-unmark") {
			const marks = new Map(KINDS.flatMap((kind) => phone.lines[kind].map((line) => [lineHash(kind, line), line.carrier] as const)));
			for (const kind of KINDS) (next[kind] as object[]) = (next[kind] as { carrier?: string }[]).map((line) => ({ ...line, carrier: marks.get(lineHash(kind, line)) ?? line.carrier }));
		}
		phone.lines = next;
	}
	if (fault === "erase") phone.lines.chains = simplifyChains(phone.lines.chains);
	phone.states.set(computer.name, graphStateAfter(mine, saved, out, { skipped, hash, ...(graph ? { graph } : {}) }));
	return transfers;
}

/** The learner empties the Trash of a device. */
export function emptyTrashOf(d: GraphDevice, fault?: GraphFault): void {
	for (const [id, family] of d.families) d.families.set(id, emptyTrash(family));
	d.lines = eraseHidden(d.lines, familyOf(d));
	if (fault !== "no-forget") for (const [name, state] of d.states) d.states.set(name, graphStateAfterErase(state));
}

export const threeDevices = () => [newGraphDevice("p", "phone"), newGraphDevice("a", "computer"), newGraphDevice("b", "computer")] as const;

const hex = (n: number) => n.toString(16).padStart(12, "0");

/** One random run. It gives the first problem, or null. */
export function randomGraphRun(seed: number, fault?: GraphFault): string | null {
	const { below: int, pick: pickOne, chance } = random(seed);
	const pick = <T>(list: readonly T[]): T | undefined => pickOne(list);
	const devices = threeDevices();
	const [phone, a, b] = devices;
	let count = 0;
	const next = () => ++count;
	/** The lines that a learner made: they must not go away. */
	const real = new Map<string, { kind: LineKind; ideas: string[]; at: GraphDevice; family: string }>();
	const falseWords = new Set<string>();
	const removedIds = new Set<string>();
	const firstNames = new Map<string, string>();
	let erased = false;

	const learn = (d: GraphDevice) => {
		let id = pick([...d.families.keys()]);
		if (id === undefined || chance(0.2)) id = `chat_${hex(next()).slice(0, 8)}_${hex(next()).slice(4)}`;
		const message = { ...reply(`m${next()}`), ...(d.kind === "phone" ? { madeOn: "phone" } : {}) } as LhMessage;
		const family = d.families.get(id);
		const live = family?.versions[0];
		if (family && !live) return;
		d.families.set(id, family ? { ...family, versions: [{ ...live!, messages: [...live!.messages, message] }, ...family.versions.slice(1)] } : newFamily(id, [version([message])]));
		const messageId = chance(0.4) ? "" : message.id;
		const point = [{ chatId: id, messageId }];
		const add = <K extends LineKind>(kind: K, line: GraphLines[K][number], ideas: string[]) => {
			(d.lines[kind] as object[]) = [...d.lines[kind], line];
			real.set(lineHash(kind, line), { kind, ideas, at: d, family: id });
		};
		const known = d.lines.nodes.map((line) => line.id);
		const idea = `n_${hex(next())}`;
		add("nodes", node(idea, point), [idea]);
		const old = pick(known);
		if (old !== undefined && chance(0.4)) add("nodes", node(old, point, { name: `later ${next()}`, aliases: ["x"] }), [old]);
		if (old !== undefined) {
			const more = pick(known)!;
			const premises = more !== old && chance(0.5) ? [old, more] : [old];
			add("chains", chain(`arg_${hex(next())}`, premises, idea, point), [...premises, idea]);
			if (premises.length === 2) add("chains", chain(`arg_${hex(next())}`, [old], idea, point), [old, idea]);
		}
		// The phone can also extract a message of the computer. The computer never takes this line.
		const other = live?.messages.find((m) => m.madeOn !== "phone");
		if (d.kind === "phone" && other) d.lines.coverage = [...d.lines.coverage, coverage(id, messageFingerprint(other))];
		if (d.kind === "phone") for (const fp of familyEvidence(d.families.get(id)!).phoneFingerprints) if (!d.lines.coverage.some((line) => line.fp === fp)) add("coverage", coverage(id, fp), []);
	};

	const lies = (computer: GraphDevice) => {
		const known = computer.lines.nodes.map((line) => line.id);
		const [x, y] = [pick(known), pick(known)];
		const id = pick([...computer.families.keys()]) ?? "chat_none00_00000000";
		const lie = <T extends GraphNode>(line: T): T => (falseWords.add(lineHash("nodes", line)), line);
		const point = [{ chatId: id, messageId: "" }];
		return {
			nodes: [null, { bad: 1 }, ...(x ? [lie(node(x, [], { name: "false" })), lie(node(x, [], { aliases: ["false"] }))] : [])],
			chains: [chain(`arg_${hex(next())}`, ["n_ffffffffffff"], x ?? "n_eeeeeeeeeeee", point), ...(x && y && x !== y ? [chain(`arg_${hex(next())}`, [x], y, point), chain(`arg_${hex(next())}`, [y], x, point)] : [])],
			coverage: [coverage(id, "f".repeat(64))],
			removed: { ids: known.slice(0, 2), notes: [] },
		};
	};

	const check = (when: string): string | null => {
		for (const d of devices) {
			const have = new Set(KINDS.flatMap((kind) => d.lines[kind].map((line) => lineHash(kind, line))));
			for (const [hash, { ideas, at }] of real) if (at === d && !erased && !ideas.some((x) => removedIds.has(x)) && !have.has(hash)) return `${when}: ${d.name} lost its own line`;
			for (const line of d.lines.nodes) if (!firstNames.has(`${d.name} ${line.id}`)) firstNames.set(`${d.name} ${line.id}`, line.name);
			const seen = new Set<string>();
			for (const line of d.lines.nodes) {
				if (!seen.has(line.id) && !erased && firstNames.get(`${d.name} ${line.id}`) !== line.name) return `${when}: ${d.name} shows another name`;
				seen.add(line.id);
				if (falseWords.has(lineHash("nodes", line))) return `${when}: false words on ${d.name}`;
			}
			for (const line of d.lines.chains) if ([...line.premises, line.conclusion].some((x) => !seen.has(x))) return `${when}: an argument on ${d.name} has no idea`;
			const view = viewOf(d);
			const shown = new Set(view.nodes.map((line) => line.id));
			for (const line of view.chains) if ([...line.premises, line.conclusion].some((x) => !shown.has(x))) return `${when}: the view of ${d.name} has a broken argument`;
		}
		return null;
	};

	for (let step = 0; step < 30; step++) {
		const d = pick(devices)!;
		const what = int(12);
		if (what < 5) learn(d);
		else if (what < 9) {
			const computer = pick([a, b])!;
			for (const id of new Set([...phone.families.keys(), ...computer.families.keys()])) if (chance(0.7)) syncFamily(phone, computer, id);
			syncGraph(phone, computer, chance(0.3) ? lies(computer) : {}, fault);
		} else if (what === 9) {
			const [id, family] = pick([...d.families].filter(([, f]) => f.versions.length > 0)) ?? [];
			if (id && family) d.families.set(id, deleteVersion(family, family.versions[0]!, "delete-nodes", `d${next()}`, clock(d.kind)));
		} else if (what === 10) {
			const [id, family] = pick([...d.families].filter(([, f]) => f.trash.length > 0)) ?? [];
			if (id && family && chance(0.4)) d.families.set(id, restoreVersion(family, family.trash[0]!.version, clock(d.kind)));
			else if (id) {
				erased = true;
				emptyTrashOf(d, fault);
			}
		} else if (d.kind === "computer" && d.lines.nodes.length > 2) {
			const id = pick(d.lines.nodes)!.id;
			removedIds.add(id);
			d.removed = { ...d.removed, ids: [...d.removed.ids, id] };
			d.lines = { ...d.lines, nodes: d.lines.nodes.filter((line) => line.id !== id), chains: d.lines.chains.filter((line) => ![...line.premises, line.conclusion].includes(id)) };
		}
		const problem = check(`step ${step}`);
		if (problem) return problem;
	}
	// The learner restores all lessons. Then nothing is hidden, and each line must be on each device.
	for (let round = 0; round < 8; round++) {
		for (const d of devices) for (const [id, family] of d.families) for (const { version: old } of family.trash) d.families.set(id, restoreVersion(d.families.get(id)!, old, clock(d.kind)));
		for (const computer of [a, b]) {
			for (const id of new Set([...phone.families.keys(), ...computer.families.keys()])) syncFamily(phone, computer, id);
			syncGraph(phone, computer, {}, fault);
		}
		const problem = check(`round ${round}`);
		if (problem) return problem;
	}
	for (const computer of [a, b]) if (syncGraph(phone, computer, {}, fault) !== 0) return `the sync with ${computer.name} does not end`;
	for (const [hash, { kind, ideas, family }] of real) {
		if (kind === "coverage" || ideas.some((x) => removedIds.has(x))) continue;
		const has = (d: GraphDevice) => d.lines[kind].some((line) => lineHash(kind, line) === hash);
		if (erased && !devices.some(has)) continue; // each device emptied its Trash
		for (const d of devices) {
			// A device that never had a deleted lesson does not take its ideas.
			const waits = !d.families.has(family) || (kind === "chains" && ideas.some((x) => !d.lines.nodes.some((line) => line.id === x)));
			if (!waits && !has(d)) return `a real line is not on ${d.name}`;
		}
	}
	return null;
}
