/**
 * The choice of the learner about the ideas of a deleted lesson, and the limit
 * for lessons that a device never had (ADR 0005, sections 4 and 9).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatRecord } from "@orbitutor/core/contracts";
import type { Mark } from "@orbitutor/core/sync/budget";
import { emptyTrash, isStrange, keepsIdeas, passTrashDay, startTrashDays, trashKey, wireDeletes } from "@orbitutor/core/sync/deletes";
import type { GraphLines } from "@orbitutor/core/sync/graph-lines";
import { eraseAfterTrash, graphView } from "@orbitutor/core/sync/graph-view";
import { continueVersion, deleteVersion, mergeFamily, newFamily, restoreVersion, type MergeResult } from "@orbitutor/core/sync/lesson";
import { SYNC_LIMITS } from "@orbitutor/core/sync/limits";
import { parseFamily } from "@orbitutor/core/sync/parse";
import type { SyncFamily, SyncVersion, WireDelete } from "@orbitutor/core/sync/types";
import { versionOfRecord, versionsToSend, wireVersion } from "@orbitutor/core/sync/version";
import { node } from "./helpers/sync-graph-world.ts";
import { clock, idsOf, iso, NOW, sent, thread, user, version } from "./helpers/sync-records.ts";

const L = "chat_mv27rrra_feff23b6";
const lesson = (ids: string, text = "text") => version(ids.split(" ").map((id) => user(id, { content: `${text} ${id}` })));
type Mode = WireDelete["mode"];
const record = (id: string, ids: string, mode: Mode = "delete-nodes", cancelled = false, family = L): WireDelete => ({ id, family, messageIds: ids.split(" "), mode, cancelled });
const receive = (mine: SyncFamily | null, versions: SyncVersion[], deletes: WireDelete[], carrier = "p", others: SyncFamily[] = [], id = L): MergeResult =>
	mergeFamily(id, mine, parseFamily(sent({ versions, deletes }), id, "phone"), { from: "phone", carrier, now: NOW }, () => others);
const deleted = (mode: Mode, ids = "m1 m2", id = "mine"): SyncFamily => {
	const family = newFamily(L, [lesson(ids)]);
	return deleteVersion(family, family.versions[0]!, mode, id, clock());
};

const idea = (n: number) => `n_${String(n).padStart(12, "0")}`;
/** Two ideas with a message, and one with an empty message id. */
const lines: GraphLines = { nodes: ["m1", "m2", ""].map((messageId, n) => node(idea(n), [{ chatId: L, messageId }])), chains: [], coverage: [], checkpoints: [] };
const visible = (family: SyncFamily, of = lines) => graphView(of, (id) => (id === L ? family : undefined)).nodes.length;
/** What stays in the file after the Trash is empty. */
const kept = (family: SyncFamily) => eraseAfterTrash(lines, [emptyTrash(family)], []).lines.nodes.length;

describe("the learner kept the ideas, and another device sends a delete with them", () => {
	it("while the lesson is in the Trash: nothing hides, nothing is erased, and the days continue", () => {
		const { family, movedToTrash } = receive(deleted("preserve-graph"), [], [record("bad", "m1 m2")]);
		assert.deepEqual([visible(family), kept(family), movedToTrash.length, family.trash.map((entry) => entry.daysLeft)], [3, 3, 0, [SYNC_LIMITS.trashDays]]);
		assert.equal(visible(emptyTrash(family).family), 3);
	});
	it("with a cancel of the learner's record: the version gets a new notice and new days", () => {
		const { family, movedToTrash } = receive(deleted("preserve-graph"), [], [record("mine", "m1 m2", "preserve-graph", true), record("bad", "m1 m2")]);
		assert.deepEqual([movedToTrash.map(idsOf), family.trash.map((entry) => entry.daysLeft)], [["m1 m2"], [null]]);
		// No day passes before the notice, so nothing leaves the file.
		const later = passTrashDay(family);
		assert.deepEqual([later.left.length, eraseAfterTrash(lines, [later], []).lines.nodes.length], [0, 3]);
		assert.equal(visible(restoreVersion(family, family.trash[0]!.version, clock())), 3);
	});
	it("the same in two requests, in both orders", () => {
		const cancel = record("mine", "m1 m2", "preserve-graph", true);
		for (const [first, second] of [[cancel, record("bad", "m1 m2")], [record("bad", "m1 m2"), cancel]] as const) {
			const one = receive(deleted("preserve-graph"), [], [first]).family;
			const two = receive(one, [], [second]);
			assert.deepEqual([two.movedToTrash.length + Number(one.trash.length === 0 && two.family.trash.length > 0) > 0, two.family.trash.map((entry) => entry.daysLeft)], [true, [null]]);
		}
	});
	it("after the Trash is empty: a false version and its delete hide only the false message", () => {
		const empty = emptyTrash(deleted("preserve-graph")).family;
		const one = receive(empty, [lesson("m1 m2 x9")], []).family;
		const { family, movedToTrash } = receive(one, [], [record("bad", "m1 m2 x9")]);
		assert.deepEqual([movedToTrash.map(idsOf), visible(family), kept(family), visible(emptyTrash(family).family)], [["m1 m2 x9"], 3, 3, 3]);
	});
	it("after the Trash is empty: a cancel cannot hide ideas, because no version is here for a notice", () => {
		const both = emptyTrash(receive(deleted("preserve-graph"), [], [record("bad", "m1 m2")]).family).family;
		const { family, movedToTrash } = receive(both, [], [record("mine", "m1 m2", "preserve-graph", true)]);
		assert.deepEqual([visible(family), movedToTrash.length], [3, 0]);
		// The record still travels, and the family is not an unknown one.
		assert.equal(wireDeletes(family).find((r) => r.id === "bad")!.cancelled, false);
	});
	it("evidence with no message id gets a new notice too", () => {
		// An older lesson with this id is deleted here with its ideas kept. Another version is in the Trash after "OK".
		const old = receive(emptyTrash(deleted("preserve-graph")).family, [lesson("y")], []).family;
		const noticed = receive(old, [], [record("bad", "y")]).family;
		const waiting = startTrashDays(noticed, new Set(noticed.trash.map((entry) => trashKey(entry.version))));
		const plain = { ...lines, nodes: [lines.nodes[2]!] };
		assert.deepEqual([visible(waiting, plain), waiting.trash[0]!.daysLeft], [1, SYNC_LIMITS.trashDays]);
		const { family, movedToTrash } = receive(waiting, [], [record("mine", "m1 m2", "preserve-graph", true)]);
		assert.deepEqual([visible(family, plain), family.trash[0]!.daysLeft, movedToTrash.map(idsOf)], [0, null, ["y"]]);
	});
});

describe("two versions of one lesson, deleted here with different choices", () => {
	it("the ideas of the shared messages stay, in both orders", () => {
		const [keep, gone] = [lesson("m1 b"), lesson("m1 c")];
		const plain = { ...lines, nodes: [lines.nodes[0]!] };
		for (const order of [[keep, gone], [gone, keep]]) {
			let family = newFamily(L, [keep, gone]);
			for (const one of order) {
				const version = family.versions.find((v) => idsOf(v) === idsOf(one))!;
				family = deleteVersion(family, version, one === keep ? "preserve-graph" : "delete-nodes", idsOf(one).replace(" ", "-"), clock());
				assert.equal(visible(family, plain), 1);
			}
			assert.equal(eraseAfterTrash(plain, [emptyTrash(family)], []).lines.nodes.length, 1);
			// Another device cancels the "keep", and no version is here for a notice.
			const later = receive(emptyTrash(family).family, [], [record("m1-b", "m1 b", "preserve-graph", true)]);
			assert.deepEqual([visible(later.family, plain), later.movedToTrash.length], [1, 0]);
		}
	});
});

describe("another device deleted the ideas, and the Trash is empty here", () => {
	const at = (ids: string): GraphLines => ({ ...lines, nodes: ids.split(" ").map((messageId, n) => node(idea(n), [{ chatId: L, messageId }])) });
	it("a false `keep` for another lesson and its cancel bring no idea back", () => {
		const hidden = emptyTrash(receive(newFamily(L, [lesson("m5 m6")]), [], [record("true", "m5 m6")], "q").family).family;
		const one = receive(hidden, [lesson("z")], [], "bad").family;
		const two = receive(one, [], [record("bad", "z", "preserve-graph")], "bad").family;
		const { family } = receive(emptyTrash(two).family, [], [record("bad", "z", "preserve-graph", true)], "bad");
		assert.deepEqual([hidden, one, two, family].map((f) => visible(f, at("m5 m6"))), [0, 0, 0, 0]);
	});
	it("a cancel of the learner's `keep` brings back only what the learner kept", () => {
		const mine = receive(deleted("preserve-graph"), [lesson("m1 m2 m3")], [], "q").family;
		const hidden = emptyTrash(receive(mine, [], [record("true", "m1 m2 m3")], "q").family).family;
		const { family } = receive(hidden, [], [record("mine", "m1 m2", "preserve-graph", true)], "bad");
		assert.deepEqual([hidden, family].map((f) => ["m1", "m2", "m3"].map((id) => visible(f, at(id)))), [[1, 1, 0], [1, 1, 0]]);
	});
	it("a cancel of the learner's `keep` hides no idea with an empty message id", () => {
		const mine = receive(deleted("preserve-graph"), [lesson("m1 m2 m3")], [], "q").family;
		const hidden = emptyTrash(receive(mine, [], [record("true", "m1 m2 m3")], "q").family).family;
		const { family, movedToTrash } = receive(hidden, [], [record("mine", "m1 m2", "preserve-graph", true)], "bad");
		const plain = { ...lines, nodes: [lines.nodes[2]!] };
		assert.deepEqual([visible(hidden, plain), visible(family, plain), movedToTrash.length], [1, 1, 0]);
		// This fact stays on this device.
		assert.deepEqual([family.deletes.some((r) => r.keepsRest), wireDeletes(family).some((r) => "keepsRest" in r), keepsIdeas([])], [true, false, false]);
	});
});

describe("the mark `keepsRest` ends when the lesson is here again", () => {
	/** The learner kept the ideas and emptied the Trash. Then a request has only the cancel. */
	const marked = () => receive(emptyTrash(deleted("preserve-graph")).family, [], [record("mine", "m1 m2", "preserve-graph", true)]).family;
	const marks = (family: SyncFamily) => family.deletes.filter((r) => r.keepsRest).length;
	it("the learner then deletes the lesson with its ideas: all ideas hide and leave the file", () => {
		const back = receive(marked(), [lesson("m1 m2")], []).family;
		const gone = deleteVersion(back, back.versions[0]!, "delete-nodes", "second", clock());
		assert.deepEqual([marks(marked()), marks(back), visible(back), visible(gone), kept(gone)], [1, 0, 3, 0, 0]);
	});
	it("another device then deletes the lesson: the ideas hide only with a notice, and no idea with no message id leaves the file", () => {
		const back = receive(marked(), [lesson("m1 m2 x")], []).family;
		const { family, movedToTrash } = receive(back, [], [record("bad", "m1 m2 x")]);
		assert.deepEqual([movedToTrash.map(idsOf), family.trash.map((entry) => entry.daysLeft), visible(family), kept(family)], [["m1 m2 x"], [null], 0, 1]);
	});
	it("a version that arrives already deleted is not here, so the mark stays", () => {
		const { family } = receive(marked(), [lesson("m1 m2 x")], [record("bad", "m1 m2 x")]);
		assert.deepEqual([family.versions.length, marks(family), visible(family)], [0, 1, 3]);
	});
});

describe("two honest devices with different choices", () => {
	const both = (first: Mode, second: Mode | null) => {
		const mine = second ? deleted(second) : newFamily(L, [lesson("m1 m2")]);
		return receive(mine, [], [record("other", "m1 m2", first)]).family;
	};
	it("the choice on this device wins, in both orders", () => {
		for (const [other, mine, shown] of [["delete-nodes", "preserve-graph", 3], ["preserve-graph", "delete-nodes", 0], ["delete-nodes", null, 0], ["preserve-graph", null, 3]] as const) {
			const family = both(other, mine);
			assert.deepEqual([visible(family), kept(family)], [shown, shown], `${other} ${mine}`);
		}
	});
	it("with no choice here, `keep` wins, whatever arrives first", () => {
		const records = [record("a", "m1 m2", "delete-nodes"), record("b", "m1 m2", "preserve-graph")];
		for (const [one, two] of [records, [...records].reverse()] as [WireDelete, WireDelete][]) {
			const family = receive(receive(newFamily(L, [lesson("m1 m2")]), [], [one], "p").family, [], [two], "q").family;
			assert.deepEqual([family.trash.length, visible(family), kept(family)], [1, 3, 3]);
		}
	});
	it("only the versions of the notice start their days", () => {
		const shown = both("delete-nodes", null);
		assert.deepEqual(startTrashDays(shown, new Set([trashKey(shown.trash[0]!.version)])).trash.map((entry) => entry.daysLeft), [SYNC_LIMITS.trashDays]);
	});
});

describe("a lesson that this device never had", () => {
	const max = SYNC_LIMITS.deletes;
	/** One device sends 30 full lists for new families, with some versions that do not stay. */
	const flood = (versions: SyncVersion[], ids: string) => {
		const families: SyncFamily[] = [];
		let full = 0;
		for (let n = 0; n < 30; n++) {
			const id = `chat_mv27rrra_${String(n).padStart(8, "0")}`;
			const result = receive(null, versions, Array.from({ length: max }, (_, i) => record(`r${i}`, ids, "delete-nodes", false, id)), "bad", families, id);
			full += result.full;
			families.push(result.family);
		}
		return { full, records: families.reduce((sum, f) => sum + f.deletes.length, 0), texts: families.reduce((sum, f) => sum + f.otherTexts.length, 0), strange: families.every(isStrange) };
	};
	const limit = { full: 30 * max - 2 * SYNC_LIMITS.strangeDeletes, records: 2 * SYNC_LIMITS.strangeDeletes, texts: 0, strange: true };
	it("the limit applies with no version", () => assert.deepEqual(flood([], "x"), limit));
	it("the limit applies with an empty version", () => assert.deepEqual(flood([version([])], "x"), limit));
	it("the limit applies with versions that the same request deletes, and no text stays", () => assert.deepEqual(flood([lesson("x", "one"), lesson("x y", "two")], "x y"), limit));
	it("a true lesson with old records comes in complete", () => {
		const { family, full } = receive(null, [lesson("a b")], [record("old", "z"), record("dead", "a")]);
		assert.deepEqual([family.versions.map(idsOf), family.deletes.length, full], [["a b"], 2, 0]);
	});
});

describe("the mark of a lesson that the learner continues", () => {
	const received = (): SyncFamily => receive(null, [lesson("a")], [], "bad").family;
	it("the version becomes a version of the learner, and the family is settled", () => {
		const family = received();
		const old = family.versions[0]!;
		assert.equal(old.carrier, "bad");
		const next = continueVersion(family, old, { messages: [...old.messages, user("b")] }, clock());
		assert.deepEqual(next.versions.map((v) => [idsOf(v), v.carrier]), [["a b", undefined]]);
		// Also when the caller gives the full version with its old mark.
		const full = continueVersion(family, old, { ...old, messages: [...old.messages, user("b")] }, clock());
		assert.deepEqual(full.versions.map((v) => v.carrier), [undefined]);
		assert.throws(() => continueVersion(next, old, { messages: [] }, clock()));
	});
});

it("a store must give the mark of a lesson record", () => {
	const saved = { id: L, title: "t", createdAt: iso(1), updatedAt: iso(1), messages: [user("a")] } as unknown as ChatRecord;
	const [name, folder] = [{ value: "t", change: 1, by: "phone" as const }, { value: null, change: 0, by: "computer" as const }];
	const markOf = (mark: Mark) => (({ carrier, relayed }) => [carrier, relayed])(versionOfRecord(saved, name, folder, mark));
	assert.deepEqual([markOf({ carrier: "bad", relayed: true }), markOf({ carrier: "bad" }), markOf({})], [["bad", true], ["bad", undefined], [undefined, undefined]]);
});

describe("rules that keep a true item in the body", () => {
	it("a restore travels, also when the record came in a full list", () => {
		const max = SYNC_LIMITS.deletes;
		const mine = newFamily(L, [lesson("a")]);
		const list = (from: number, n: number) => Array.from({ length: n }, (_, i) => record(`r${from + i}`, `x${from + i}`));
		const full = receive(receive(mine, [], list(0, max)).family, [], [...list(max, max - 1), record("last", "a")]).family;
		const restored = restoreVersion(full, full.trash[0]!.version, clock());
		assert.deepEqual(wireDeletes(restored).filter((r) => r.id === "last").map((r) => r.cancelled), [true]);
	});
	it("a side chat of another device travels first when the learner wrote in it", () => {
		const max = SYNC_LIMITS.sideChats;
		const chats = Array.from({ length: max + 1 }, (_, i) => ({ ...thread(`t${String(i).padStart(4, "0")}`, "a", [`n${i}`]), carrier: "bad", messages: thread(`t${i}`, "a", [`n${i}`]).messages.map((m) => (i === max ? m : { ...m, carrier: "bad" })) }));
		const sentChats = wireVersion({ ...lesson("a"), sideChats: chats }, "computer").sideChats;
		assert.deepEqual([sentChats.length, sentChats.some((chat) => chat.id === chats[max]!.id)], [max, true]);
	});
	it("a version with no place does not change the texts of the next one", () => {
		const max = SYNC_LIMITS.versions;
		const mine = newFamily(L, [version([user("a")]), ...Array.from({ length: 2 * max }, (_, i) => ({ ...lesson(`a v${i}`), carrier: "p" }))]);
		const family = { ...mine, versions: mine.versions.slice(1) };
		const known = family.versions[0]!;
		const large = "x".repeat(900_000);
		// The refused version has large texts for new ids. The next one continues a known version with small texts.
		const ids = Array.from({ length: 19 }, (_, i) => `n${i}`);
		const refused = version([user("a"), ...ids.map((id) => user(id, { content: large }))]);
		const next = version([...known.messages, ...ids.map((id) => user(id, { content: "small" })), user("z", { content: large })]);
		const { family: after, full } = receive(family, [refused, next], []);
		assert.deepEqual([full, versionsToSend(after).length, after.versions.some((v) => v.messages.length === known.messages.length + ids.length + 1)], [1, max, true]);
		assert.equal(JSON.stringify(after).length < 2_000_000, true);
	});
});
