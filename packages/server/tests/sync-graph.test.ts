/** The graph rules of ADR 0005 (sections 4 and 6), one at a time. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GraphChain, GraphNode, NotesSource } from "@orbitutor/core/contracts/graph";
import { messageFingerprint } from "@orbitutor/core/coverage";
import { mergeFindings, type GraphDeps } from "@orbitutor/core/graph";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { emptyTrash } from "@orbitutor/core/sync/deletes";
import {
	eraseHidden,
	familyEvidence,
	graphHash,
	graphStateAfter,
	graphStateAfterErase,
	graphToSend,
	graphView,
	hiddenEvidence,
	lineHash,
	mergeGraph,
	mustGetGraph,
	wireGraph,
	withFamilyIds,
	type GraphLines,
	type GraphMergeContext,
	type WireGraph,
} from "@orbitutor/core/sync/graph";
import { deleteVersion, newFamily, restoreVersion } from "@orbitutor/core/sync/lesson";
import { SYNC_LIMITS } from "@orbitutor/core/sync/limits";
import { parseGraph } from "@orbitutor/core/sync/parse";
import type { SyncFamily } from "@orbitutor/core/sync/types";
import { chain, coverage, node } from "./helpers/sync-graph-world.ts";
import { clock, DAY_MS, goldenLines, iso, NOW, reply, sent, version } from "./helpers/sync-records.ts";

const L = "chat_mv27rrra_feff23b6";
const M = "chat_mv293wv5_10656952";
const id = (n: number) => `n_${n.toString(16).padStart(12, "0")}`;
const arg = (n: number) => `arg_${n.toString(16).padStart(12, "0")}`;
const NOTE = "src_000000000001";
const at = (messageId = "", chatId = L) => [{ chatId, messageId }];

const own = (extra: Partial<GraphLines> = {}): GraphLines => ({ nodes: [], chains: [], coverage: [], checkpoints: [], ...extra });
const wire = (extra: Partial<WireGraph> = {}): WireGraph => ({ ...own(), notes: [], removed: { ids: [], notes: [] }, ...extra });
const onPhone = (m: LhMessage): LhMessage => ({ ...m, madeOn: "phone" });
const lesson = newFamily(L, [version([reply("computer"), onPhone(reply("phone"))])]);
const families = new Map<string, SyncFamily>([[L, lesson]]);
const ctx = (extra: Partial<GraphMergeContext> = {}): GraphMergeContext => ({
	from: "phone",
	carrier: "p",
	now: NOW,
	familyOf: (family) => (families.has(family) ? familyEvidence(families.get(family)!) : undefined),
	removed: { ids: [], notes: [] },
	...extra,
});
const [A, B, C, D] = [1, 2, 3, 4].map((n) => node(id(n), at("computer"))) as [GraphNode, GraphNode, GraphNode, GraphNode];
const base = own({ nodes: [A, B, C, D] });
const merge = (received: Partial<WireGraph>, mine = base, extra: Partial<GraphMergeContext> = {}, notes: NotesSource[] = []) => mergeGraph(mine, notes, wire(received), ctx(extra));
const bare = <T extends object>(lines: T[]) => lines.map(({ carrier: _c, ...line }: T & { carrier?: string }) => line);

describe("the union", () => {
	it("puts the own lines first, adds a line one time and marks its device", () => {
		const link = node(id(1), at("phone"), { name: "other name", aliases: ["x"] });
		const { lines, skipped } = merge({ nodes: [link, A, link] });
		assert.deepEqual(lines.nodes, [A, B, C, D, { ...link, carrier: "p" }]);
		assert.deepEqual(skipped, []);
		assert.deepEqual(merge({ nodes: [link] }, lines).lines, lines);
	});
	it("the device is not in the hash, and the order does not matter", () => {
		assert.equal(lineHash("nodes", A), lineHash("nodes", { ...A, carrier: "p" }));
		assert.notEqual(lineHash("nodes", A), lineHash("chains", A));
		const graph = wire({ nodes: [A, B], coverage: [coverage(L, "a"), coverage(L, "b")], removed: { ids: [id(8), id(9)], notes: [] } });
		assert.equal(graphHash(graph), graphHash({ ...graph, nodes: [B, A], coverage: [...graph.coverage].reverse(), removed: { ids: [id(9), id(8)], notes: [] } }));
		assert.notEqual(graphHash(graph), graphHash({ ...graph, removed: { ids: [id(8)], notes: [] } }));
		assert.notEqual(graphHash(graph), graphHash({ ...graph, nodes: [A] }));
		assert.notEqual(graphHash(graph), graphHash({ ...graph, notes: [{ id: NOTE, filePath: "a", importedAt: iso(1) }] }));
		assert.notEqual(graphHash(graph), graphHash({ ...graph, removed: { ids: [id(8), id(9)], notes: [{ id: NOTE, importedAt: iso(1) }] } }));
	});
	it("the golden graph goes to an empty phone and comes back with no change", () => {
		const lines = own({ nodes: goldenLines("nodes"), chains: goldenLines("chains"), coverage: goldenLines("coverage"), checkpoints: goldenLines("sessions") });
		const received = parseGraph(sent(wireGraph(lines, [])), "computer").graph;
		const phone = mergeGraph(own(), [], received, ctx({ from: "computer", carrier: "c" }));
		assert.equal(phone.skipped.length, 0);
		assert.equal(graphHash(wireGraph(phone.lines, [])), graphHash(wireGraph(lines, [])));
		assert.deepEqual(wireGraph(phone.lines, [], undefined, "c"), wire());
	});
	it("a computer never gets its own lines back, but another computer does", () => {
		const lines = own({ nodes: [A, { ...B, carrier: "c1" }] });
		assert.deepEqual(wireGraph(lines, [], undefined, "c1").nodes, [A]);
		assert.deepEqual(wireGraph(lines, [], undefined, "c2").nodes, [A, B]);
	});
	it("a line that the computer does not have any more loses its mark", () => {
		const lines = own({ nodes: [{ ...A, carrier: "c1" }, { ...B, carrier: "c1" }, { ...C, carrier: "c2" }] });
		assert.deepEqual(merge({ nodes: [A] }, lines, { from: "computer", carrier: "c1" }).lines.nodes, [{ ...A, carrier: "c1" }, B, { ...C, carrier: "c2" }]);
	});
	it("the lines of a copy get the family id", () => {
		const lines = own({ nodes: [node(id(1), [...at("m", "fork_1"), ...at("n", M)])], chains: [chain(arg(1), [id(1)], id(2), at("m", M))], coverage: [coverage("fork_1", "a")], checkpoints: [{ chatId: "fork_1", foldedAt: iso(1) }] });
		const next = withFamilyIds(lines, (record) => (record === "fork_1" ? L : record));
		assert.deepEqual(next.nodes[0]!.provenance, [...at("m"), ...at("n", M)]);
		assert.equal(next.chains[0], lines.chains[0]);
		assert.deepEqual([next.coverage[0]!.chatId, next.checkpoints[0]!.chatId], [L, L]);
	});
	it("one other device has at most 100,000 lines here", () => {
		const many = Array.from({ length: SYNC_LIMITS.graphLines }, (_, i) => ({ ...coverage(L, String(i)), carrier: "p" }));
		const phone = coverage(L, messageFingerprint(lesson.versions[0]!.messages[1]!));
		assert.throws(() => merge({ coverage: [phone] }, own({ coverage: many })), { code: "too-many" });
		assert.equal(merge({ coverage: [phone] }, own({ coverage: many.map((line) => ({ ...line, carrier: "q" })) })).lines.coverage.length, many.length + 1);
	});
});

describe("the lines from a phone", () => {
	const taken = (received: Partial<WireGraph>, extra: Partial<GraphMergeContext> = {}, mine = base) => {
		const { lines, skipped } = merge(received, mine, extra);
		const count = (g: GraphLines) => g.nodes.length + g.chains.length + g.coverage.length + g.checkpoints.length;
		assert.equal(count(lines) + skipped.length, count(mine) + count(wire(received)));
		return skipped.map((line) => line.needs ?? "never");
	};

	it("real lines pass: an empty message id, evidence from the computer, and lessons with no `madeOn`", () => {
		assert.deepEqual(taken({ nodes: [node(id(5), at("computer"))], chains: [chain(arg(1), [id(1)], id(5), at()), chain(arg(2), [id(2)], id(5), at("phone"))] }), []);
	});
	it("a line needs a family, a message and a note that the computer has", () => {
		assert.deepEqual(taken({ nodes: [node(id(5), at("", M)), node(id(6), at("x")), node(id(7), at("", NOTE)), node(id(8), [...at("phone"), ...at("", M)])] }), [
			{ kind: "family", id: M },
			{ kind: "message", family: L, id: "x" },
			{ kind: "note", id: NOTE },
			{ kind: "family", id: M },
		]);
		const { lines, notes } = merge({ nodes: [node(id(7), at("", NOTE))], notes: [{ id: NOTE, filePath: "a.md", importedAt: iso(1) }], checkpoints: [{ chatId: NOTE, foldedAt: iso(1) }] });
		assert.deepEqual([lines.nodes.length, lines.checkpoints.length, notes.length], [5, 1, 1]);
		assert.deepEqual(taken({ nodes: [node(id(7), at("x", NOTE))], notes: [{ id: NOTE, filePath: "a.md", importedAt: iso(1) }] }), ["never"]);
	});
	it("a message of the Trash or of a delete record is also evidence", () => {
		const deleted = deleteVersion(lesson, lesson.versions[0]!, "delete-nodes", "d", clock());
		for (const family of [deleted, emptyTrash(deleted)]) assert.deepEqual(taken({ nodes: [node(id(5), at("computer"))] }, { familyOf: () => familyEvidence(family) }), []);
	});
	it("a line with no provenance cannot add words to a real idea", () => {
		assert.deepEqual(taken({ nodes: [node(id(1), [], { name: "false" }), node(id(5), [], { aliases: ["x"] }), node(id(5), []), node(id(5), [], { name: "again" })] }), ["never", "never", "never"]);
		assert.deepEqual(taken({ chains: [chain(arg(1), [id(1)], id(2), [])] }), ["never"]);
	});
	it("a phone cannot mark a message of the computer as done", () => {
		const [computer, phone] = lesson.versions[0]!.messages.map((m) => messageFingerprint(m)) as [string, string];
		assert.deepEqual(taken({ coverage: [coverage(L, phone), coverage(L, computer), coverage(M, phone)] }), [{ kind: "fingerprint", family: L, id: computer }, { kind: "family", id: M }]);
		assert.deepEqual(taken({ checkpoints: [{ chatId: L, foldedAt: iso(1) }, { chatId: NOTE, foldedAt: iso(1) }] }), ["never", { kind: "note", id: NOTE }]);
	});
	it("an argument needs ideas that exist after the merge", () => {
		assert.deepEqual(taken({ chains: [chain(arg(1), [id(1), id(9)], id(2), at()), chain(arg(2), [id(1)], id(8), at())] }), [{ kind: "idea", id: id(9) }, { kind: "idea", id: id(8) }]);
		assert.deepEqual(taken({ nodes: [node(id(9), at())], chains: [chain(arg(1), [id(1), id(9)], id(2), at())] }), []);
	});
	it("an argument cannot use an idea two times or prove itself", () => {
		assert.deepEqual(taken({ chains: [chain(arg(1), [id(1), id(1)], id(2), at()), chain(arg(2), [id(1)], id(1), at())] }), ["never", "never"]);
	});
	it("two different arguments cannot have one id", () => {
		const mine = { ...base, chains: [chain(arg(1), [id(1), id(2)], id(3), at())] };
		assert.deepEqual(taken({ chains: [chain(arg(1), [id(4)], id(3), at()), chain(arg(1), [id(2), id(1)], id(3), at("phone")), chain(arg(2), [id(1)], id(4), at()), chain(arg(2), [id(2)], id(4), at())] }, {}, mine), ["never", "never"]);
	});
	it("one bad line does not stop the others", () => {
		const good = node(id(5), at("phone"));
		const { lines, skipped } = merge({ nodes: [node(id(1), []), good, node(id(6), at("", M))] });
		assert.deepEqual([bare(lines.nodes).at(-1), skipped.length], [good, 2]);
	});
	it("the phone takes the old lines of a computer that have unknown evidence", () => {
		assert.deepEqual(taken({ nodes: [node(id(5), at("x", M)), node(id(1), [])], coverage: [coverage(M, "a")], checkpoints: [{ chatId: M, foldedAt: iso(1) }] }, { from: "computer" }), []);
	});
});

describe("the depth of the arguments", () => {
	/** A path of `n` arguments: idea 100, 101 and so on. */
	const path = (n: number, from = 100) => ({ nodes: Array.from({ length: n + 1 }, (_, i) => node(id(from + i), at())), chains: Array.from({ length: n }, (_, i) => chain(arg(from + i), [id(from + i)], id(from + i + 1), at())) });
	it("takes a path of 500 arguments, and no line of a longer one", () => {
		assert.equal(merge(path(500), own()).skipped.length, 0);
		const { lines, skipped } = merge(path(501), own());
		assert.deepEqual([lines.nodes.length, lines.chains.length, skipped.length], [502, 0, 501]);
	});
	it("one more argument at either end, or a link between two paths, does not pass", () => {
		const { lines } = merge(path(500), own());
		const more = { nodes: [node(id(1), at()), node(id(2), at())], chains: [chain(arg(1), [id(1)], id(100), at()), chain(arg(2), [id(600)], id(2), at()), chain(arg(3), [id(1)], id(350), at())] };
		assert.deepEqual(merge(more, lines).skipped.map((line) => line.hash), [more.chains[0]!, more.chains[1]!].map((line) => lineHash("chains", line)));
		const two = merge(path(300, 1000), merge(path(300), own()).lines).lines;
		assert.equal(merge({ chains: [chain(arg(1), [id(400)], id(1000), at())] }, two).skipped.length, 1);
	});
	it("the own lines of the learner have no limit", () => {
		const mine = own(path(600));
		const { lines, skipped } = merge({ nodes: [A, B], chains: [chain(arg(1), [id(1)], id(2), at())] }, mine);
		assert.deepEqual([lines.chains.length, skipped.length], [601, 0]);
	});
	it("a circle and a very long path do not stop the app", () => {
		const circle = { nodes: [], chains: [chain(arg(1), [id(1)], id(2), at()), chain(arg(2), [id(2)], id(1), at())] };
		const { lines, skipped } = merge(circle);
		assert.deepEqual([lines.chains.length, skipped.length], [2, 0]);
		assert.equal(graphView(lines, () => false).chains.length, 2);
		assert.equal(merge(path(20_000), own()).skipped.length, 20_000);
	});
	it("a circle counts all its ideas", () => {
		const { nodes, chains } = path(400);
		const mine = merge({ nodes, chains: [...chains, chain(arg(1), [id(500)], id(100), at())] }, own()).lines;
		assert.equal(mine.chains.length, 401);
		const { nodes: n2, chains: c2 } = path(150, 1000);
		assert.equal(merge({ nodes: n2, chains: [...c2, chain(arg(2), [id(300)], id(1000), at())] }, mine).lines.chains.length, 401);
	});
});

describe("the simplification is only a view", () => {
	const real = chain(arg(1), [id(1), id(2)], id(3), at("computer"));
	const false_ = chain(arg(2), [id(1)], id(3), at("phone"));
	const shown = (lines: GraphLines, familyOf: (family: string) => SyncFamily | undefined = (family) => families.get(family)) => graphView(lines, hiddenEvidence(familyOf)).chains.map((line) => line.id);

	it("a false short argument hides the real one, and no line goes away", () => {
		const { lines } = merge({ chains: [false_] }, { ...base, chains: [real] });
		assert.deepEqual(bare(lines.chains), [real, false_]);
		assert.deepEqual(shown(lines), [arg(2)]);
	});
	it("the next extraction also keeps it, only after the first sync", () => {
		for (const keepRedundantChains of [true, undefined]) {
			const saved = { nodes: [A, B, C], chains: [real, false_] as GraphChain[] };
			const graphStore = {
				readNodes: () => saved.nodes,
				readChains: () => saved.chains,
				appendCoverage: () => {},
				appendCheckpoint: () => {},
				rewriteLedgers: (next: { chains: GraphChain[] }) => void (saved.chains = next.chains),
			};
			mergeFindings(L, { propositions: [], chains: [] }, { links: [] }, { graphStore } as unknown as GraphDeps, { foldedAt: iso(1), coverage: [], ...(keepRedundantChains ? { keepRedundantChains } : {}) });
			assert.deepEqual(saved.chains.map((line) => line.id), keepRedundantChains ? [arg(1), arg(2)] : [arg(2)]);
		}
	});
	it("the real argument shows again on both devices when the lesson of the false one is deleted", () => {
		const other = newFamily(M, [version([onPhone(reply("lie"))])]);
		const lie = chain(arg(2), [id(1)], id(3), at("lie", M));
		const lines = { ...base, chains: [real, lie] };
		const deleted = deleteVersion(other, other.versions[0]!, "delete-nodes", "d", clock());
		for (const mine of [lines, { ...lines, chains: [lie, real] }]) {
			assert.deepEqual(shown(mine, (family) => (family === M ? other : lesson)), [arg(2)]);
			assert.deepEqual(shown(mine, (family) => (family === M ? deleted : lesson)), [arg(1)]);
		}
	});
	it("an idea of a deleted lesson does not hide an argument", () => {
		const { lines } = merge({ chains: [false_] }, { ...base, chains: [real] }, { removed: { ids: [arg(2)], notes: [] } });
		assert.deepEqual(shown(lines), [arg(1)]);
	});
});

describe("the ideas of a deleted lesson (section 4)", () => {
	const two = newFamily(L, [version([reply("s"), reply("a")]), version([reply("s"), reply("b")])]);
	const lines = own({ nodes: [node(id(1), at("s")), node(id(2), at("a")), node(id(3), at("")), node(id(4), [...at("a"), ...at("x", M)])], chains: [chain(arg(1), [id(1)], id(2), at("s")), chain(arg(2), [id(1)], id(3), at("a"))] });
	const view = (family: SyncFamily, of = lines) => {
		const { nodes, chains, hiddenIdeas } = graphView(of, hiddenEvidence((name) => (name === L ? family : undefined)));
		return { ideas: nodes.map((line) => line.id), arguments: chains.map((line) => line.id), hiddenIdeas };
	};
	const versionA = two.versions.find((v) => v.messages[1]!.id === "a")!;
	const oneGone = deleteVersion(two, versionA, "delete-nodes", "d1", clock());
	const allGone = deleteVersion(oneGone, oneGone.versions[0]!, "delete-nodes", "d2", clock());

	it("one of two versions hides only its own ideas", () => assert.deepEqual(view(oneGone), { ideas: [id(1), id(3), id(4)], arguments: [], hiddenIdeas: 1 }));
	it("the last version also hides the evidence with no message, and other evidence stays", () => assert.deepEqual(view(allGone), { ideas: [id(4)], arguments: [], hiddenIdeas: 3 }));
	it("`preserve-graph`, a cancelled record and a record of another lesson hide nothing", () => {
		const all = { ideas: [id(1), id(2), id(3), id(4)], arguments: [arg(1), arg(2)], hiddenIdeas: 0 };
		assert.deepEqual(view(two), all);
		assert.deepEqual(view(deleteVersion(two, versionA, "preserve-graph", "d", clock())), all);
		assert.deepEqual(view(restoreVersion(oneGone, oneGone.trash[0]!.version, clock())), all);
		assert.deepEqual(view({ ...oneGone, deletes: oneGone.deletes.map((record) => ({ ...record, held: false })) }), all);
	});
	it("changes no line", () => {
		const before = JSON.stringify(lines);
		view(allGone);
		assert.equal(JSON.stringify(lines), before);
	});
	it("erases the hidden lines only when the version leaves the Trash", () => {
		const withRows = { ...lines, coverage: [coverage(L, "a"), coverage(M, "b")], checkpoints: [{ chatId: L, foldedAt: iso(1) }] };
		const familyOf = (family: SyncFamily) => (name: string) => (name === L ? family : undefined);
		assert.deepEqual(eraseHidden(withRows, familyOf(allGone)), withRows);
		const next = eraseHidden(withRows, familyOf(emptyTrash(allGone)));
		assert.deepEqual([next.nodes.map((line) => line.id), next.chains, next.coverage.map((line) => line.chatId), next.checkpoints], [[id(4)], [], [M], []]);
		assert.deepEqual(next.nodes[0]!.provenance, at("x", M));
		const half = eraseHidden(withRows, familyOf(emptyTrash(oneGone)));
		assert.deepEqual([half.nodes.map((line) => line.id), half.coverage.length], [[id(1), id(3), id(4)], 2]);
	});
	it("a line that comes back after that stays hidden", () => {
		const gone = emptyTrash(allGone);
		const again = mergeGraph(eraseHidden(lines, () => gone), [], wire({ nodes: [lines.nodes[1]!] }), ctx({ familyOf: () => familyEvidence(gone) }));
		assert.equal(again.lines.nodes.some((line) => line.id === id(2)), true);
		assert.deepEqual(view(gone, again.lines).ideas, [id(4)]);
	});
});

describe("the removal list (section 6)", () => {
	const mine = { ...base, chains: [chain(arg(1), [id(1)], id(2), at()), chain(arg(2), [id(3)], id(4), at())] };
	it("a removed idea, its links and its arguments do not come back to the computer", () => {
		const { lines, skipped } = merge({ nodes: [A, node(id(1), at(), { aliases: ["x"] })], chains: [mine.chains[0]!] }, own({ nodes: [B] }), { removed: { ids: [id(1)], notes: [] } });
		assert.deepEqual([lines.nodes, lines.chains, skipped.map((line) => line.needs)], [[B], [], [undefined, undefined, undefined]]);
	});
	it("a list from a phone changes nothing", () => {
		const { lines, moved } = merge({ removed: { ids: [id(1)], notes: [] } }, mine);
		assert.deepEqual([lines, moved.lines], [mine, own()]);
	});
	it("the phone puts the lines in its Trash", () => {
		const { lines, moved } = merge({ nodes: [A] }, mine, { from: "computer", carrier: "c", removed: { ids: [id(1), arg(2)], notes: [] } });
		assert.deepEqual([lines.nodes, lines.chains], [[B, C, D], []]);
		assert.deepEqual(moved.lines, own({ nodes: [A], chains: mine.chains }));
	});
	it("an idea that the learner restored stays on the phone", () => assert.deepEqual(merge({ removed: { ids: [id(1)], notes: [] } }, mine, { from: "computer", removed: { ids: [], notes: [] } }).lines, mine));
});

describe("the imported notes", () => {
	const note = (importedAt: number, filePath = "/Users/x/Notes/a.md") => ({ id: NOTE, filePath, importedAt: iso(importedAt) }) as NotesSource;
	const merged = (mine: NotesSource[], received: NotesSource[], extra: Partial<GraphMergeContext> = {}) => mergeGraph(own(), mine, wire(sent(wireGraph(own(), received))), ctx(extra));
	it("only the file name travels", () => {
		for (const [path, name] of [["/Users/x/a.md", "a.md"], ["C:\\Users\\x\\b.md", "b.md"], ["c.md", "c.md"], ["/", "note"]] as const) assert.equal(wireGraph(own(), [note(1, path)]).notes[0]!.filePath, name);
	});
	it("a new note arrives, and a known note keeps its own path", () => {
		assert.deepEqual(merged([], [note(1)]).notes, [{ id: NOTE, filePath: "a.md", importedAt: iso(1) }]);
		assert.deepEqual(merged([note(1)], [note(5, "x.md")]).notes, [note(5)]);
		assert.deepEqual(merged([note(5)], [note(1)]).notes, [note(5)]);
	});
	it("a delete moves the note to the Trash of the phone, and a later import stays", () => {
		const removed = { ids: [], notes: [{ id: NOTE, importedAt: iso(5) }] };
		const gone = merged([note(5)], [], { from: "computer", removed });
		assert.deepEqual([gone.notes, gone.moved.notes], [[], [note(5)]]);
		assert.deepEqual(merged([note(6)], [], { from: "computer", removed }).notes, [note(6)]);
		assert.deepEqual(merged([], [note(5)], { removed }).notes, []);
		assert.deepEqual(merged([], [note(6)], { removed }).notes.length, 1);
		assert.deepEqual(merged([note(5)], [], { removed }).notes, [note(5)]);
	});
	it("a note from the future does not pass", () => {
		assert.equal(merged([], [note(NOW + DAY_MS)]).notes.length, 1);
		assert.deepEqual([merged([], [note(NOW + DAY_MS + 1)])].map((r) => [r.notes.length, r.skipped.length]), [[0, 1]]);
	});
});

describe("no endless transfer (section 6)", () => {
	const mine = wire({ nodes: [A, B] });
	const no = () => false;
	const wait = { hash: lineHash("nodes", B), needs: { kind: "family" as const, id: L } };
	const never = { hash: lineHash("nodes", B) };
	it("sends all lines the first time, and then only after a change", () => {
		assert.equal(graphToSend(mine, null, no), mine);
		const state = graphStateAfter(mine, null, mine, { skipped: [], hash: "h" });
		assert.equal(graphToSend(mine, state, no), null);
		assert.deepEqual(graphToSend({ ...mine, nodes: [A, B, C] }, state, no)!.nodes, [A, B, C]);
		assert.deepEqual([mustGetGraph(null, "h"), mustGetGraph(state, "h"), mustGetGraph(state, "i")], [true, false, true]);
	});
	it("a skipped line waits for its lesson, and a line that always fails starts nothing", () => {
		const waiting = graphStateAfter(mine, null, mine, { skipped: [wait], hash: "h" });
		assert.equal(graphToSend(mine, waiting, no), null);
		assert.deepEqual(graphToSend(mine, waiting, (need) => need.id === L)!.nodes, [A, B]);
		assert.deepEqual(graphToSend({ ...mine, nodes: [A, B, C] }, waiting, no)!.nodes, [A, C]);
		assert.equal(graphToSend(mine, graphStateAfter(mine, null, mine, { skipped: [never], hash: "h" }), () => true), null);
	});
	it("a line that passed does not wait any more, and the others still wait", () => {
		const first = graphStateAfter(mine, null, mine, { skipped: [wait], hash: "h" });
		assert.deepEqual(graphStateAfter(mine, first, mine, { skipped: [], hash: "h" }).skipped, []);
		assert.deepEqual(graphStateAfter(mine, first, null, { skipped: [], hash: "h" }).skipped, [wait]);
		assert.deepEqual(graphStateAfter(mine, first, { ...mine, nodes: [A] }, { skipped: [], hash: "h" }).skipped, [wait]);
	});
	it("ignores a line that the phone does not have, and a double line", () => {
		const twice = { ...mine, nodes: [A, B, B] };
		assert.deepEqual(graphStateAfter(twice, null, twice, { skipped: [wait, wait, { hash: "x", needs: wait.needs }], hash: "h" }).skipped, [wait]);
	});
	it("sends a line again when the computer erased it", () => {
		const theirs = { skipped: [], hash: "h" };
		assert.equal(graphToSend(mine, graphStateAfter(mine, null, null, { ...theirs, graph: mine }), no), null);
		assert.deepEqual(graphToSend(mine, graphStateAfter(mine, null, null, { ...theirs, graph: wire({ nodes: [A] }) }), no)?.nodes, [A, B]);
		assert.equal(graphToSend(mine, graphStateAfter(mine, null, mine, { skipped: [never], hash: "h", graph: wire({ nodes: [A] }) }), no), null);
	});
	it("the phone gets the graph again after it erased lines", () => {
		const state = graphStateAfter(mine, null, null, { skipped: [], hash: "h" });
		assert.equal(mustGetGraph(graphStateAfterErase(state), "h"), true);
	});
});
