/**
 * What a third device can do (ADR 0005, sections 2, 4 and 9): the limits for
 * each device, the delete records of a lesson that this device never had, and
 * false records that try to hide or to erase the ideas of the learner.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ProvenancePoint } from "@orbitutor/core/contracts";
import { deleteKey, emptyTrash, isStrange, passTrashDay, startTrashDays, trashKey, wireDeletes, type LeftTrash } from "@orbitutor/core/sync/deletes";
import type { GraphLines } from "@orbitutor/core/sync/graph-lines";
import { receiveGraph } from "@orbitutor/core/sync/graph-merge";
import { eraseAfterTrash, graphView } from "@orbitutor/core/sync/graph-view";
import { deleteVersion, familyHash, mergeFamily, newFamily, recordsOf, restoreVersion } from "@orbitutor/core/sync/lesson";
import { SYNC_LIMITS } from "@orbitutor/core/sync/limits";
import { emptyOrganization, mergeOrganization, wireOrganization } from "@orbitutor/core/sync/organization";
import { parseFamily, parseOrganization } from "@orbitutor/core/sync/parse";
import type { Arrival, DeviceKind, SyncFamily, SyncVersion, WireDelete } from "@orbitutor/core/sync/types";
import { wireVersion } from "@orbitutor/core/sync/version";
import { clock, failed, idsOf, iso, NOW, sent, user, version } from "./helpers/sync-records.ts";

const L = "chat_mv27rrra_feff23b6";
const lesson = (ids: string, text = "text") => version(ids.split(" ").map((id) => user(id, { content: `${text} ${id}` })));
const record = (id: string, messageIds: string[], mode: WireDelete["mode"] = "delete-nodes", family = L): WireDelete => ({ id, family, messageIds, mode, cancelled: false });
const many = (n: number, make: (i: number) => WireDelete) => Array.from({ length: n }, (_, i) => make(i));
const no = (): Iterable<SyncFamily> => [];
const arrival = (carrier: string, from: DeviceKind = "phone"): Arrival => ({ carrier, from, now: NOW });
/** All goes through the parser, as in the app. */
const merge = (mine: SyncFamily | null, carrier: string, versions: SyncVersion[], deletes: WireDelete[] = [], from: DeviceKind = "phone", others = no, id = L) =>
	mergeFamily(id, mine, parseFamily(sent({ versions, deletes }), id, from), arrival(carrier, from), others);
const send = (family: SyncFamily, from: DeviceKind) => [family.versions.map((v) => wireVersion(v, from)), wireDeletes(family), from] as const;
/** `to` gets all that `from` has. */
const give = (from: SyncFamily, to: SyncFamily | null, carrier: string, kind: DeviceKind): SyncFamily => {
	const [versions, deletes] = send(from, kind);
	return merge(to, carrier, versions, deletes, kind).family;
};

describe("the limits of the lessons", () => {
	const forks = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => lesson(`a ${prefix}${i}`));
	it("20 versions from one phone, also in more than one sync", () => {
		const { phone } = SYNC_LIMITS.versions;
		assert.throws(() => merge(null, "p", forks(phone + 1, "x")), { code: "too-many" });
		const full = merge(null, "p", forks(phone, "x")).family;
		assert.equal(full.versions.length, phone);
		assert.throws(() => merge(full, "p", forks(1, "y")), { code: "too-many" });
		assert.equal(merge(full, "p", forks(phone, "x")).family.versions.length, phone);
	});
	it("a false phone cannot use the count of another phone or of the learner", () => {
		const own = newFamily(L, forks(30, "own"));
		const full = merge(own, "bad", forks(SYNC_LIMITS.versions.phone, "x")).family;
		const next = merge(full, "good", forks(1, "true")).family;
		assert.equal(next.versions.length, 30 + SYNC_LIMITS.versions.phone + 1);
		// More messages in an own version are not a version of the other device.
		assert.equal(merge(next, "bad", [lesson("a own1 more")]).family.versions.length, next.versions.length);
	});
	it("the versions in the Trash count too", () => {
		let family = merge(null, "p", forks(SYNC_LIMITS.versions.phone, "x")).family;
		family = deleteVersion(family, family.versions[0]!, "delete-nodes", "d", clock());
		assert.throws(() => merge(family, "p", forks(1, "y")), { code: "too-many" });
	});
	it("a computer can send what its phones made", () => assert.equal(merge(null, "mac", forks(SYNC_LIMITS.versions.computer, "x"), [], "computer").family.versions.length, 100));
	it("a version keeps the device that sent it first, and the mark does not travel", () => {
		const family = merge(merge(null, "p", [lesson("a")]).family, "q", [lesson("a b")]).family;
		assert.equal(family.versions[0]!.carrier, "p");
		assert.equal(JSON.stringify(send(family, "computer")).includes("carrier"), false);
		assert.equal(merge(newFamily(L, [lesson("a")]), "q", [lesson("a b")]).family.versions[0]!.carrier, undefined);
	});
});

describe("the limits of the delete records", () => {
	const max = SYNC_LIMITS.deletes;
	const own = () => newFamily(L, [lesson("a b")]);
	it("a false phone cannot stop the delete of another phone or of the learner", () => {
		const full = merge(own(), "bad", [], many(max, (i) => record(`f${i}`, [`x${i}`]))).family;
		const honest = merge(full, "good", [], [record("true", ["a", "b"])]).family;
		assert.deepEqual([honest.versions.length, honest.trash.length, honest.deletes.length], [0, 1, max + 1]);
		const mine = deleteVersion(full, full.versions[0]!, "preserve-graph", "mine", clock());
		assert.equal(mine.versions.length, 0);
		// The answer to a phone has each record of the learner, and the other computer takes it.
		assert.equal(wireDeletes(mine)[0]!.id, "mine");
		parseFamily(sent({ versions: [], deletes: wireDeletes(mine) }), L, "computer");
	});
	it("over the limit, the records of this phone that cover nothing go away first", () => {
		const full = merge(own(), "p", [], many(max, (i) => record(`f${i}`, [`x${i}`]))).family;
		const next = merge(full, "p", [], [record("true", ["a", "b"])]).family;
		assert.deepEqual([next.versions.length, next.deletes.length, next.deletes.some((r) => r.id === "true")], [0, max, true]);
		assert.equal(merge(next, "p", [], many(max, (i) => record(`g${i}`, [`x${i}`]))).family.deletes.some((r) => r.id === "true"), true);
	});
	it("the message ids of the records have a limit too", () => {
		const ids = Array.from({ length: SYNC_LIMITS.messages }, (_, i) => `x${i}`);
		const full = SYNC_LIMITS.deleteIds / ids.length;
		const next = merge(own(), "p", [], many(full, (i) => record(`f${i}`, ids))).family;
		const more = merge(next, "p", [], many(full, (i) => record(`g${i}`, ids))).family;
		assert.equal(more.deletes.length, full);
		assert.throws(() => merge(own(), "p", [], many(full + 1, (i) => record(`f${i}`, ids))), { code: "too-many" });
	});
	it("records of many devices: the ones of the learner travel first", () => {
		let family = own();
		for (let phone = 0; phone < 6; phone++) family = merge(family, `p${phone}`, [], many(max, (i) => record(`f${phone}-${i}`, ["x"]))).family;
		family = deleteVersion(family, family.versions[0]!, "delete-nodes", "mine", clock());
		const wire = wireDeletes(family);
		assert.deepEqual([family.deletes.length, wire.length, wire[0]!.id], [6 * max + 1, SYNC_LIMITS.deletes, "mine"]);
		assert.equal(Object.keys(wire[0]!).sort().join(), "cancelled,family,id,messageIds,mode");
	});
});

describe("a phone between a hostile computer and another computer", () => {
	it("the full list of the hostile computer does not stop the delete of the learner", () => {
		const own = newFamily(L, [lesson("a b")]);
		const full = merge(own, "bad", [], many(SYNC_LIMITS.deletes, (i) => record(`f${i}`, [`x${i}`])), "computer").family;
		const phone = deleteVersion(full, full.versions[0]!, "delete-nodes", "mine", clock("phone"));
		const second = give(phone, own, "p", "phone");
		assert.deepEqual([second.versions.length, second.trash.length, second.deletes.length], [0, 1, SYNC_LIMITS.deletes]);
	});
	it("the full list of folders does not stop a folder of the learner", () => {
		const folder = (id: string, carrier?: string) => ({ id, createdAt: iso(1), value: { name: "x", parentId: null, deleted: false }, change: 1, by: "phone" as const, ...(carrier ? { carrier } : {}) });
		const uuid = (i: number) => `folder_00000000-0000-0000-0000-${i.toString(16).padStart(12, "0")}`;
		const phone = { folders: [...Array.from({ length: SYNC_LIMITS.folders }, (_, i) => folder(uuid(i), "bad")), folder(uuid(99_999))], placements: [] };
		const second = mergeOrganization(emptyOrganization(), parseOrganization(sent(wireOrganization(phone))), new Set(), arrival("p"));
		assert.deepEqual([second.folders.length, second.folders[0]!.id], [SYNC_LIMITS.folders, uuid(99_999)]);
	});
});

describe("a false record with the id of a true record", () => {
	it("the true delete still works, and the hashes show the difference", () => {
		const base = newFamily(L, [lesson("m1")]);
		const honest = merge(base, "good", [], [record("r", ["m1"])]).family;
		const poisoned = merge(merge(base, "bad", [], [record("r", ["zz"])]).family, "good", [], [record("r", ["m1"])]).family;
		assert.deepEqual([honest.versions.length, poisoned.versions.length], [0, 0]);
		assert.notEqual(familyHash(honest), familyHash(poisoned));
		// Then the devices exchange the records, and they settle.
		assert.equal(familyHash(give(poisoned, honest, "mac", "computer")), familyHash(poisoned));
	});
	it("each part of a record is in its key, but `cancelled` is not", () => {
		const key = deleteKey(record("r", ["a"]));
		for (const other of [record("s", ["a"]), record("r", ["a", "b"]), record("r", ["a"], "preserve-graph")]) assert.notEqual(deleteKey(other), key);
		assert.equal(deleteKey({ ...record("r", ["a"]), cancelled: true }), key);
	});
	it("a record with another mode does not change the mode of the learner", () => {
		const family = newFamily(L, [lesson("a")]);
		const gone = deleteVersion(family, family.versions[0]!, "preserve-graph", "r", clock());
		const next = merge(gone, "bad", [], [record("r", ["a"])]).family;
		assert.deepEqual(next.deletes.map((r) => [r.mode, r.carrier]), [["preserve-graph", undefined], ["delete-nodes", "bad"]]);
	});
});

describe("other texts", () => {
	const text = (f: SyncFamily, carrier: string) => f.otherTexts.filter((other) => other.carrier === carrier).map((other) => (other.message as { content: string }).content);
	it("each device has its own place, so a false text does not take the one of the true text", () => {
		const base = newFamily(L, [lesson("m", "mine")]);
		const bad = merge(merge(base, "bad", [lesson("m", "false 1")]).family, "bad", [lesson("m", "false 2")]).family;
		const both = merge(bad, "good", [lesson("m", "true")]).family;
		assert.deepEqual([text(both, "bad"), text(both, "good")], [["false 1 m"], ["true m"]]);
		assert.equal((both.versions[0]!.messages[0] as { content: string }).content, "mine m");
	});
	it("the first text can be false: the true text of a later device is there", () => {
		const first = merge(null, "bad", [lesson("m", "false A")]).family;
		assert.deepEqual(text(merge(first, "good", [lesson("m", "true")]).family, "good"), ["true m"]);
	});
	it("they stay after a save as JSON", () => {
		const family = merge(newFamily(L, [lesson("m", "mine")]), "p", [lesson("m", "other")]).family;
		assert.deepEqual((sent(family) as SyncFamily).otherTexts, family.otherTexts);
		assert.equal(family.otherTexts.length, 1);
	});
});

describe("the delete records of a lesson that this device never had", () => {
	const gone = () => {
		const family = newFamily(L, [lesson("a b")]);
		return deleteVersion(family, family.versions[0]!, "delete-nodes", "d", clock());
	};
	it("the device keeps them as a family with no versions, and gives them to the next device", () => {
		const phone = give(gone(), null, "mac 1", "computer");
		assert.deepEqual([phone.versions.length, phone.trash.length, phone.deletes.length, isStrange(phone)], [0, 0, 1, true]);
		assert.deepEqual(recordsOf(phone), []);
		const second = give(phone, null, "p", "phone");
		assert.equal(familyHash(second), familyHash(gone()));
		// A computer that still has the lesson gets the delete.
		const third = give(second, newFamily(L, [lesson("a b")]), "mac 2", "computer");
		assert.deepEqual([third.versions.length, third.trash.length], [0, 1]);
	});
	it("a lesson that arrives later is deleted at once, and a restore brings it back", () => {
		const phone = give(gone(), null, "mac 1", "computer");
		const late = merge(phone, "mac 2", [lesson("a b")], [], "computer").family;
		assert.deepEqual([late.versions.length, late.trash.length], [0, 0]);
		const restored = restoreVersion(gone(), lesson("a b"), clock());
		assert.deepEqual(give(restored, late, "mac 1", "computer").versions.map(idsOf), ["a b"]);
	});
	it("one device can send only a limited number of them, and it uses no count of another one", () => {
		const families: SyncFamily[] = [];
		const name = (i: number) => `chat_a${i}_feff23b6`;
		const add = (id: string, carrier: string, records = 1, ids = 1) => {
			const next = merge(null, carrier, [], many(records, (n) => record(`d${n}`, Array.from({ length: ids }, (_, k) => `x${k}`), "delete-nodes", id)), "phone", () => families, id).family;
			families.push(next);
		};
		for (let i = 0; i < SYNC_LIMITS.strangeDeletes / 200; i++) add(name(i), "bad", 200);
		assert.throws(() => add(name(500), "bad"), { code: "too-many" });
		add(name(501), "good");
		// A lesson that is here needs no place.
		families.push(newFamily(name(502), [lesson("a")]));
		assert.equal(merge(families.at(-1)!, "bad", [], [record("d", ["a"], "delete-nodes", name(502))], "phone", () => families, name(502)).family.versions.length, 0);
		// The learner's own delete records do not count.
		const [first] = families;
		assert.equal(families.filter(isStrange).length, SYNC_LIMITS.strangeDeletes / 200 + 1);
		assert.equal(isStrange({ ...first!, deletes: [{ ...first!.deletes[0]!, carrier: undefined }] } as SyncFamily), false);
	});
	it("their message ids have a limit too", () => {
		const families: SyncFamily[] = [];
		const ids = Array.from({ length: SYNC_LIMITS.messages }, (_, i) => `x${i}`);
		const name = (i: number) => `chat_a${i}_feff23b6`;
		const add = (i: number) => families.push(merge(null, "bad", [], many(20, (n) => record(`d${n}`, ids, "delete-nodes", name(i))), "phone", () => families, name(i)).family);
		const full = SYNC_LIMITS.strangeDeleteIds / (20 * ids.length);
		for (let i = 0; i < full; i++) add(i);
		assert.throws(() => add(full), { code: "too-many" });
	});
});

// ─── The ideas ───────────────────────────────────────────────────────────────

const id = (n: number) => `n_${String(n).padStart(12, "0")}`;
const from = (...messageIds: string[]): ProvenancePoint[] => messageIds.map((messageId) => ({ chatId: L, messageId }));
const idea = (n: number, provenance: ProvenancePoint[]) => ({ id: id(n), name: `idea ${n}`, statement: "s", aliases: [], createdAt: iso(1), provenance });
const link = (n: number, a: number, b: number, provenance: ProvenancePoint[]) => ({ id: `arg_${String(n).padStart(12, "0")}`, premises: [id(a)], conclusion: id(b), createdAt: iso(1), provenance });
const graph = (nodes: GraphLines["nodes"], chains: GraphLines["chains"] = []): GraphLines => ({ nodes, chains, coverage: [], checkpoints: [] });
const shown = (lines: GraphLines, family: SyncFamily) => graphView(lines, (name) => (name === L ? family : undefined)).nodes.map((node) => node.name);
const left = (lines: GraphLines, gone: LeftTrash) => eraseAfterTrash(lines, [gone], []).lines.nodes.map((node) => node.name);

describe("false records and the ideas of the learner", () => {
	const lines = graph([idea(1, from("m1")), idea(2, from("m2")), idea(3, from(""))], [link(1, 1, 2, from("m2"))]);
	/** The learner deleted the lesson and kept its ideas. Its Trash is empty. */
	const keptIdeas = () => {
		const family = newFamily(L, [lesson("m1 m2")]);
		return emptyTrash(deleteVersion(family, family.versions[0]!, "preserve-graph", "mine", clock())).family;
	};
	it("a false version and a false delete with the old message ids hide nothing and erase nothing", () => {
		const attacked = merge(merge(keptIdeas(), "bad", [lesson("x1")]).family, "bad", [], [record("false", ["x1", "m1", "m2"])]);
		assert.deepEqual(attacked.movedToTrash.map(idsOf), ["x1"]);
		assert.deepEqual(attacked.family.deletes.map((r) => r.heldIds), [["m1", "m2"], ["x1"]]);
		assert.deepEqual(shown(lines, attacked.family), ["idea 1", "idea 2", "idea 3"]);
		const gone = emptyTrash(attacked.family);
		assert.deepEqual([shown(lines, gone.family), left(lines, gone)], [["idea 1", "idea 2", "idea 3"], ["idea 1", "idea 2", "idea 3"]]);
	});
	it("a false delete of a lesson that is not here hides nothing", () => {
		const family = merge(null, "bad", [], [record("false", ["m1", "m2"])]).family;
		assert.deepEqual(shown(lines, family), ["idea 1", "idea 2", "idea 3"]);
	});
	it("evidence with no message id stays in the files after a false version and its delete", () => {
		const attacked = merge(merge(null, "bad", [lesson("x1")]).family, "bad", [], [record("false", ["x1"])]).family;
		const gone = emptyTrash(attacked);
		assert.deepEqual(left(graph([idea(3, from(""))]), gone), ["idea 3"]);
		const family = newFamily(L, [lesson("x1")]);
		assert.deepEqual(left(graph([idea(3, from(""))]), emptyTrash(deleteVersion(family, family.versions[0]!, "delete-nodes", "mine", clock()))), []);
	});
	it("evidence with no message id stays visible when the learner kept the ideas of one version", () => {
		let family = newFamily(L, [lesson("m1"), lesson("m2")]);
		for (const [i, v] of family.versions.entries()) family = deleteVersion(family, v, i === 0 ? "preserve-graph" : "delete-nodes", `d${i}`, clock());
		assert.deepEqual(shown(graph([idea(3, from(""))]), family), ["idea 3"]);
	});
	it("a message in a lesson that is still here stays evidence", () => {
		const family = newFamily(L, [lesson("m1 m2"), lesson("m1 m3")]);
		const gone = emptyTrash(deleteVersion(family, family.versions[0]!, "delete-nodes", "mine", clock()));
		assert.deepEqual([shown(lines, gone.family), left(lines, gone)], [["idea 1", "idea 3"], ["idea 1", "idea 3"]]);
	});
	it("only the versions that left the Trash now erase their evidence", () => {
		let family = newFamily(L, [lesson("m1"), lesson("m2")]);
		for (const v of family.versions) family = deleteVersion(family, v, "delete-nodes", `d${idsOf(v)}`, clock());
		family = { ...family, trash: family.trash.map((entry) => ({ ...entry, daysLeft: idsOf(entry.version) === "m1" ? 1 : 2 })) };
		const first = passTrashDay(family);
		assert.deepEqual([first.left.map(idsOf), left(lines, first)], [["m1"], ["idea 2", "idea 3"]]);
		assert.deepEqual(left(lines, passTrashDay(first.family)), ["idea 1"]);
	});
});

describe("three devices", () => {
	const lines = graph([idea(1, from("a"))]);
	const wire = { ...lines, notes: [], removed: { ids: [], notes: [] } };
	it("a computer that never had the deleted lesson takes its ideas from the phone and shows them", () => {
		const family = newFamily(L, [lesson("a b")]);
		const first = deleteVersion(family, family.versions[0]!, "delete-nodes", "d", clock());
		const phone = give(first, null, "mac 1", "computer");
		const second = give(phone, null, "p", "phone");
		const answer = receiveGraph(sent(wire), { lines: graph([]), notes: [] }, { ...arrival("p"), familyOf: (name) => (name === L ? second : undefined), removed: { ids: [], notes: [] } });
		assert.deepEqual([answer.skipped, answer.lines.nodes.length, shown(answer.lines, second)], [[], 1, ["idea 1"]]);
		// Without the record, the line waits for the lesson.
		const without = receiveGraph(sent(wire), { lines: graph([]), notes: [] }, { ...arrival("p"), familyOf: () => undefined, removed: { ids: [], notes: [] } });
		assert.deepEqual(without.skipped.map((line) => line.needs), [[{ kind: "family", id: L }]]);
	});
	it("a delete with only failed replies in the Trash has no message and hides nothing else", () => {
		const empty = merge(newFamily(L, [version([failed("f")])]), "p", [], [record("d", [])]).family;
		assert.equal(empty.versions.length, 0);
		assert.deepEqual(shown(graph([idea(1, from("a"))]), empty), ["idea 1"]);
	});
	it("the notice starts the days only of the versions that it showed", () => {
		let family = merge(newFamily(L, [lesson("a b"), lesson("a c")]), "p", [], [record("d", ["a", "b"])]).family;
		const seen = new Set(family.trash.map((entry) => trashKey(entry.version)));
		family = merge(family, "p", [], [record("e", ["a", "c"])]).family;
		assert.deepEqual(startTrashDays(family, seen).trash.map((entry) => [idsOf(entry.version), entry.daysLeft]).sort(), [["a b", 30], ["a c", null]]);
	});
});
