/**
 * When the graph travels again (ADR 0005, section 6): the lines that wait, what
 * they wait for, and the hashes that a store saves.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GraphChain, GraphNode, ProvenancePoint } from "@orbitutor/core/contracts/graph";
import { messageFingerprint } from "@orbitutor/core/coverage";
import type { LhMessage } from "@orbitutor/core/native-messages";
import { fromStoredLine, graphHash, lineHash, toStoredLine, wireGraph, type GraphLines, type SkippedLine, type WireGraph } from "@orbitutor/core/sync/graph-lines";
import { receiveGraph, type GraphMergeContext } from "@orbitutor/core/sync/graph-merge";
import { graphStateAfter, graphToSend, mustGetGraph, skippedCounts, type AgreedFamilies, type GraphSyncState } from "@orbitutor/core/sync/graph-transfer";
import { deleteVersion, newFamily } from "@orbitutor/core/sync/lesson";
import type { SyncFamily } from "@orbitutor/core/sync/types";
import { chain, coverage, node } from "./helpers/sync-graph-world.ts";
import { clock, iso, NOW, reply, sent, version } from "./helpers/sync-records.ts";

const L = "chat_mv27rrra_feff23b6";
const M = "chat_mv293wv5_10656952";
const NOTE = "src_000000000001";
const id = (n: number) => `n_${n.toString(16).padStart(12, "0")}`;
const arg = (n: number) => `arg_${n.toString(16).padStart(12, "0")}`;
const from = (messageId: string, chatId = L): ProvenancePoint[] => [{ chatId, messageId }];
const none: GraphLines = { nodes: [], chains: [], coverage: [], checkpoints: [] };
const wire = (extra: Partial<WireGraph> = {}): WireGraph => ({ ...none, notes: [], removed: { ids: [], notes: [] }, ...extra });
const phoneReply = (messageId: string) => ({ ...reply(messageId), madeOn: "phone" }) as LhMessage;
const lesson = (name: string, ...ids: string[]): SyncFamily => newFamily(name, [version(ids.map(phoneReply))]);
const only =
	(...families: SyncFamily[]): AgreedFamilies =>
	(name) =>
		families.find((family) => family.id === name);

/** A computer with its lessons, and one sync of the phone with it. */
class Computer {
	lines: GraphLines = none;
	families: SyncFamily[] = [];
	state: GraphSyncState | null = null;
	removed: string[] = [];
	/** One graph sync. It gives the hashes that the phone sent, or null for no transfer. */
	sync(mine: WireGraph, notes: WireGraph["notes"] = []): string[] | null {
		const agreed = only(...this.families);
		const out = graphToSend(mine, this.state, agreed, NOW);
		let skipped: SkippedLine[] = [];
		if (out) {
			const ctx: GraphMergeContext = { from: "phone", carrier: "p", now: NOW, removed: { ids: this.removed, notes: [] }, familyOf: agreed };
			const result = receiveGraph(sent(out), { lines: this.lines, notes }, ctx);
			this.lines = result.lines;
			skipped = result.skipped;
		}
		this.state = sent(graphStateAfter(mine, this.state, out, { skipped, hash: "h" }, agreed, NOW));
		return out && [...out.nodes, ...out.chains, ...out.coverage, ...out.checkpoints, ...out.notes].map((line) => ("id" in line ? line.id : (line as unknown as { fp: string }).fp));
	}
}

describe("a line that waits", () => {
	it("travels alone when its lesson is equal on the two devices, and then never again", () => {
		const computer = new Computer();
		const mine = wire({ nodes: [node(id(1), from("a")), node(id(2), from("b", M))] });
		assert.deepEqual(computer.sync(mine), [id(1), id(2)]);
		assert.deepEqual(computer.state!.skipped.map((line) => [line.reason, line.needs]), [["waiting", [{ kind: "family", id: L }]], ["waiting", [{ kind: "family", id: M }]]]);
		assert.equal(computer.sync(mine), null);
		computer.families.push(lesson(L, "a"));
		assert.deepEqual(computer.sync(mine), [id(1)]);
		assert.equal(computer.sync(mine), null);
		assert.deepEqual([computer.lines.nodes.length, computer.state!.skipped.length], [1, 1]);
	});
	it("waits for a message, and a new message of the lesson starts one more try", () => {
		const computer = new Computer();
		computer.families = [lesson(L, "a")];
		const mine = wire({ nodes: [node(id(1), from("later"))] });
		assert.deepEqual([computer.sync(mine), computer.sync(mine)], [[id(1)], null]);
		computer.families = [lesson(L, "a", "b")];
		assert.equal(computer.sync(mine), null);
		computer.families = [lesson(L, "a", "later")];
		assert.deepEqual([computer.sync(mine), computer.sync(mine)], [[id(1)], null]);
		assert.equal(computer.lines.nodes.length, 1);
	});
	it("a coverage line waits for the message of the phone", () => {
		const computer = new Computer();
		computer.families = [lesson(L, "a")];
		const fp = messageFingerprint(phoneReply("b"));
		const mine = wire({ coverage: [coverage(L, fp)] });
		assert.deepEqual([computer.sync(mine), computer.sync(mine)], [[fp], null]);
		computer.families = [lesson(L, "a", "b")];
		assert.deepEqual([computer.sync(mine), computer.sync(mine), computer.lines.coverage.length], [[fp], null, 1]);
	});
	it("an argument travels with the idea that it waits for", () => {
		const computer = new Computer();
		computer.families = [lesson(L, "a")];
		const mine = wire({ nodes: [node(id(1), from("a")), node(id(2), from("b", M))], chains: [chain(arg(1), [id(1)], id(2), from("a"))] });
		assert.deepEqual([computer.sync(mine)?.length, computer.sync(mine)], [3, null]);
		computer.families.push(lesson(M, "b"));
		assert.deepEqual([computer.sync(mine), computer.sync(mine)], [[id(2), arg(1)], null]);
		assert.equal(computer.lines.chains.length, 1);
	});
	it("an idea travels after its note arrived", () => {
		const computer = new Computer();
		const note = { id: NOTE, filePath: "a.md", importedAt: iso(NOW * 2) };
		const mine = wire({ nodes: [node(id(1), from("", NOTE))], notes: [note] });
		assert.deepEqual([computer.sync(mine)?.length, computer.sync(mine)], [2, null]);
		assert.deepEqual(computer.state!.skipped.map((line) => line.reason).sort(), ["future", "waiting"]);
		// A new import has a good time.
		const later = wire({ ...mine, notes: [{ ...note, importedAt: iso(NOW) }] });
		computer.sync(later);
		assert.equal(computer.sync(later), null);
		assert.equal(computer.lines.nodes.length, 1);
	});
	it("a line that can never pass starts no transfer, whatever the computer gets", () => {
		const computer = new Computer();
		computer.removed = [id(3)];
		const mine = wire({ nodes: [node(id(1), []), node(id(2), from("a"), { aliases: ["x"] }), node(id(3), from("a"))], chains: [chain(arg(1), [id(1)], id(2), [])] });
		computer.families = [lesson(L, "a")];
		assert.equal(computer.sync(mine)?.length, 4);
		for (const messages of [["a", "b"], ["a", "b", "c"]]) {
			computer.families = [lesson(L, ...messages)];
			assert.equal(computer.sync(mine), null, messages.join());
		}
		assert.deepEqual(computer.state!.skipped.map((line) => line.reason).sort(), ["evidence", "removed"]);
	});
	it("a wrong answer of the computer cannot make a loop", () => {
		// The computer always says that the line waits for a message that it has.
		const mine = wire({ nodes: [node(id(1), from("a"))] });
		const agreed = only(lesson(L, "a"));
		const skipped: SkippedLine[] = [{ kind: "nodes", hash: lineHash("nodes", mine.nodes[0]!), reason: "waiting", needs: [{ kind: "message", family: L, id: "a" }] }];
		const first = graphStateAfter(mine, null, mine, { skipped, hash: "h" }, agreed, NOW);
		assert.equal(graphToSend(mine, first, agreed, NOW), null);
		// After a change of the lesson, it tries one time more.
		const changed = only(lesson(L, "a", "b"));
		const again = graphToSend(mine, first, changed, NOW)!;
		assert.equal(again.nodes.length, 1);
		assert.equal(graphToSend(mine, graphStateAfter(mine, first, again, { skipped, hash: "h" }, changed, NOW), changed, NOW), null);
	});
});

describe("the state of the phone", () => {
	const mine = wire({ nodes: [node(id(1), from("a")), node(id(2), from("a"))] });
	const computerHas = (...nodes: GraphNode[]) => graphStateAfter(mine, null, mine, { skipped: [], hash: "h", got: { received: wire({ nodes }), early: false } }, only(), NOW);
	it("a line that the computer lost travels again", () => {
		assert.equal(graphToSend(mine, computerHas(...mine.nodes), only(), NOW), null);
		assert.deepEqual(graphToSend(mine, computerHas(mine.nodes[0]!), only(), NOW)!.nodes.length, 2);
	});
	it("a new own line sends all lines without the ones that wait", () => {
		const waiting: SkippedLine = { kind: "nodes", hash: lineHash("nodes", mine.nodes[0]!), reason: "waiting", needs: [{ kind: "family", id: L }] };
		const state = graphStateAfter(mine, null, mine, { skipped: [waiting], hash: "h" }, only(), NOW);
		const more = wire({ nodes: [...mine.nodes, node(id(3), from("a"))] });
		assert.deepEqual(graphToSend(more, state, only(), NOW)!.nodes.map((line) => line.id), [id(2), id(3)]);
	});
	it("forgets a skipped line that the phone does not have any more", () => {
		const gone: SkippedLine = { kind: "nodes", hash: "f".repeat(64), reason: "removed" };
		assert.deepEqual(graphStateAfter(mine, null, mine, { skipped: [gone], hash: "h" }, only(), NOW).skipped, []);
	});
	it("gets the graph of the computer only after a change", () => {
		const state = computerHas(...mine.nodes);
		assert.deepEqual([mustGetGraph(null, "h", NOW), mustGetGraph(state, "h", NOW), mustGetGraph(state, "other", NOW)], [true, false, true]);
	});
	it("the message for the learner counts only real problems", () => {
		const line = (kind: SkippedLine["kind"], reason: SkippedLine["reason"]): SkippedLine => ({ kind, reason, hash: "x" });
		assert.deepEqual(skippedCounts([line("nodes", "waiting"), line("nodes", "removed"), line("chains", "evidence"), line("chains", "renamed"), line("chains", "circle"), line("notes", "future"), line("coverage", "waiting")]), { ideas: 1, arguments: 2, notes: 1 });
	});
});

describe("a false argument with the id of a real one", () => {
	const nodes = [1, 2, 3].map((n) => node(id(n), from("a")));
	const real = chain(arg(9), [id(2)], id(3), from("a"));
	const lie = chain(arg(9), [id(1)], id(3), from("a"));
	const family = lesson(L, "a");
	const give = (lines: GraphLines, chains: GraphChain[], carrier: string, removed: string[] = []) =>
		receiveGraph(sent(wire({ chains })), { lines, notes: [] }, { from: "phone", carrier, now: NOW, removed: { ids: removed, notes: [] }, familyOf: only(family) });
	it("the real argument is there with a new id, which is the same on each device", () => {
		const first = give({ ...none, nodes }, [lie], "bad");
		const both = give(first.lines, [real], "good");
		assert.deepEqual(both.skipped.map((line) => line.reason), ["renamed"]);
		const [, second] = both.lines.chains;
		assert.deepEqual([second!.premises, second!.id === arg(9), second!.carrier], [[id(2)], false, "good"]);
		assert.equal(give(first.lines, [real], "other").lines.chains[1]!.id, second!.id);
		// The delete of the false one does not touch the real one.
		assert.deepEqual(give(both.lines, [real], "good").lines.chains.length, 2);
		assert.deepEqual(give({ ...first.lines, chains: [] }, [lie, real], "good", [arg(9)]).lines.chains, []);
	});
	it("no other argument can take the new id", () => {
		const renamed = give(give({ ...none, nodes }, [lie], "bad").lines, [real], "good").lines.chains[1]!.id;
		assert.match(renamed, /^arg_[0-9a-f]{64}$/);
		const taken = give({ ...none, nodes }, [lie, { ...lie, id: renamed }], "bad");
		assert.deepEqual([taken.lines.chains.length, taken.skipped.map((line) => line.reason)], [1, ["shape"]]);
		assert.equal(give(taken.lines, [real], "good").lines.chains[1]!.id, renamed);
		// The true argument travels with this id to the next device.
		assert.equal(give({ ...none, nodes }, [{ ...real, id: renamed }], "next").lines.chains.length, 1);
	});
	it("a removed new id does not come back", () => {
		const first = give({ ...none, nodes }, [lie], "bad").lines;
		const renamed = give(first, [real], "good").lines.chains[1]!.id;
		const again = give(first, [real], "good", [renamed]);
		assert.deepEqual([again.lines.chains.length, again.skipped.map((line) => line.reason)], [1, ["removed"]]);
	});
	it("two lines of one argument keep their id", () => {
		const other = { ...real, createdAt: iso(5) };
		assert.deepEqual(give({ ...none, nodes }, [real, other], "good").lines.chains.map((line) => line.id), [arg(9), arg(9)]);
	});
});

describe("the saved hash of a line", () => {
	const line = { ...node(id(1), from("a")), carrier: "p" };
	it("a stored line has the hash and the device, and it gives the same line back", () => {
		const stored = sent(toStoredLine("nodes", line));
		assert.deepEqual([stored.hash, stored.carrier], [lineHash("nodes", line), "p"]);
		assert.deepEqual(fromStoredLine("nodes", stored), line);
	});
	it("the sync uses the saved hash and does not calculate it again", () => {
		const read = fromStoredLine("nodes", { ...line, hash: "e".repeat(64) });
		assert.equal(lineHash("nodes", read), "e".repeat(64));
		const [out] = wireGraph({ ...none, nodes: [read] }, []).nodes;
		assert.equal(lineHash("nodes", out!), "e".repeat(64));
	});
	it("a line with no good hash gets a new one, and a changed copy never has the old one", () => {
		const { hash } = toStoredLine("nodes", line);
		for (const wrong of [undefined, "", "x", 1]) assert.equal(lineHash("nodes", fromStoredLine("nodes", { ...line, hash: wrong })), hash);
		const read = fromStoredLine("nodes", toStoredLine("nodes", line));
		assert.notEqual(lineHash("nodes", { ...read, name: "other" }), hash);
		assert.notEqual(lineHash("chains", read), hash);
	});
	it("the hash of a graph does not depend on saved hashes", () => {
		const nodes = [node(id(1), from("a")), node(id(2), from("a"))];
		assert.equal(graphHash(wire({ nodes: nodes.map((item) => fromStoredLine("nodes", sent(toStoredLine("nodes", item)))) })), graphHash(wire({ nodes: sent(nodes) })));
	});
});

it("a delete record with no text of this device makes its lines good, and the lines stay visible", () => {
	const family = lesson(L, "a");
	const gone = deleteVersion(family, family.versions[0]!, "delete-nodes", "d", clock());
	const strange: SyncFamily = { ...newFamily(L), deletes: gone.deletes.map((record) => ({ ...record, heldIds: [], carrier: "p" })) };
	const computer = new Computer();
	computer.families = [strange];
	assert.deepEqual(computer.sync(wire({ nodes: [node(id(1), from("a")), node(id(2), from("other"))] })), [id(1), id(2)]);
	assert.deepEqual([computer.lines.nodes.map((line) => line.id), computer.state!.skipped.length], [[id(1)], 1]);
});
