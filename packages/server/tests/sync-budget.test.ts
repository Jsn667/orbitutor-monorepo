/**
 * The limits when one device is hostile (ADR 0005, section 9). An item of the
 * learner always stays and travels, a known item always gets its update, and a
 * full list stops no other item. See also `sync-budget-model.test.ts`.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { GraphNode } from "@orbitutor/core/contracts/graph";
import { asOwn, cutToBudget, Intake, type Marked } from "@orbitutor/core/sync/budget";
import { mustSync, settledHashes } from "@orbitutor/core/sync/settled";
import { isStrange, unionDeletes, wireDeletes } from "@orbitutor/core/sync/deletes";
import { graphHash, wireGraph, type GraphLines } from "@orbitutor/core/sync/graph-lines";
import { receiveGraph } from "@orbitutor/core/sync/graph-merge";
import { graphStateAfter, graphToSend } from "@orbitutor/core/sync/graph-transfer";
import { deleteVersion, familyHash, leftOut, mergeFamily, newFamily, renameVersion, restoreVersion } from "@orbitutor/core/sync/lesson";
import { BUDGETS, SYNC_LIMITS } from "@orbitutor/core/sync/limits";
import { emptyOrganization, mergeOrganization, organizationHash, wireOrganization, type SyncFolder, type SyncOrganization } from "@orbitutor/core/sync/organization";
import { isLessonSize } from "@orbitutor/core/sync/message";
import { parseDeletes, parseFamily, parseOrganization } from "@orbitutor/core/sync/parse";
import { newLedgerLines, parseLedger, wireLedger } from "@orbitutor/core/sync/practice";
import type { Arrival, DeviceKind, SyncFamily, SyncVersion, WireDelete } from "@orbitutor/core/sync/types";
import { itemsToSend, versionsToSend, wireVersion } from "@orbitutor/core/sync/version";
import { clock, extraction, failed, idsOf, iso, NOW, sent, thread, turn, user, version } from "./helpers/sync-records.ts";

const L = "chat_mv27rrra_feff23b6";
const list = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));
const arrival = (carrier: string, from: DeviceKind): Arrival => ({ carrier, from, now: NOW });

/** Short lists, so that the tests are fast. "The fullest lists" below uses the real numbers. */
const short = (name: keyof typeof BUDGETS, items: number) => {
	const real = BUDGETS[name] as { items: number };
	before(() => void ((BUDGETS as Record<string, object>)[name] = { ...real, items }));
	after(() => void ((BUDGETS as Record<string, object>)[name] = real));
	return items;
};

describe("the one rule for a list", () => {
	const item = (n: number, carrier?: string, relayed?: true): Marked<{ n: number }> => ({ n, ...(carrier ? { carrier } : {}), ...(relayed ? { relayed } : {}) });
	const cut = (items: Marked<{ n: number }>[], limit = 8) => {
		const result = cutToBudget(items, { items: limit });
		assert.equal(result.items.length + result.cut, items.length);
		return result.items.map((x) => x.n);
	};
	it("the items of the learner travel, and the other devices share the rest", () => {
		assert.deepEqual(cut([...list(9, (i) => item(i, "bad")), item(20), item(21)]), [0, 1, 2, 3, 4, 5, 20, 21]);
		assert.deepEqual(cut([...list(9, (i) => item(i, "bad")), item(20, "good"), item(21, "good")]), [0, 1, 2, 3, 4, 5, 20, 21]);
		assert.deepEqual(cut([...list(9, (i) => item(i, "bad")), ...list(9, (i) => item(20 + i, "good"))]), [0, 1, 2, 3, 20, 21, 22, 23]);
		assert.deepEqual(cut([...list(9, (i) => item(i, "a", true)), ...list(9, (i) => item(10 + i, "a"))]), [0, 1, 2, 3, 10, 11, 12, 13]);
		assert.deepEqual(cut([item(9, "bad"), ...list(8, (i) => item(i))]), [0, 1, 2, 3, 4, 5, 6, 7]);
	});
	it("a later item of a device changes nothing that travels already", () => {
		const items = list(9, (i) => item(i, "bad"));
		assert.deepEqual(cut([...items, item(30, "bad")]), cut(items));
	});
	it("two full devices do not sync again when nothing changed", () => {
		assert.deepEqual([mustSync("a", "a", null, NOW), mustSync("a", "b", null, NOW)], [false, true]);
		const saved = { mine: "a", theirs: "b" };
		assert.deepEqual([mustSync("a", "b", saved, NOW), mustSync("c", "b", saved, NOW), mustSync("a", "c", saved, NOW)], [false, true, true]);
	});
});

// ─── The folders ─────────────────────────────────────────────────────────────

describe("the folders", () => {
	const folder = (i: number, extra: Partial<SyncFolder> = {}): SyncFolder => ({
		id: `folder_00000000-0000-0000-0000-${i.toString(16).padStart(12, "0")}`,
		createdAt: iso(1),
		value: { name: "x", parentId: null, deleted: false },
		change: 1,
		by: "phone",
		...extra,
	});
	const of = (folders: SyncFolder[]): SyncOrganization => ({ folders, placements: [] });
	const give = (from: SyncOrganization, to: SyncOrganization, carrier: string, kind: DeviceKind) => mergeOrganization(to, parseOrganization(sent(wireOrganization(from))), new Set(), arrival(carrier, kind));
	const max = short("folders", 500);
	const places = short("places", 500);
	it("a new folder of the learner arrives after a full list, again and again", () => {
		let sender = of(list(3 * max, (i) => folder(i, { carrier: "bad" })));
		let receiver = give(sender, emptyOrganization(), "p", "phone").organization;
		assert.equal(receiver.folders.length, max);
		for (const id of [900_001, 900_002]) {
			sender = of([...sender.folders, folder(id)]);
			receiver = give(sender, receiver, "p", "phone").organization;
			assert.equal(receiver.folders.at(-1)!.id, folder(id).id);
		}
		assert.equal(organizationHash(receiver), organizationHash(sender));
	});
	it("a hostile device fills only its own place, and its known folders still get their updates", () => {
		let mine = of([folder(0)]);
		for (let i = 0; i < 4; i++) mine = give(of(list(max, (n) => folder(100_000 * (i + 1) + n))), mine, "bad", "phone").organization;
		assert.equal(mine.folders.length, 2 * max + 1);
		const { organization, full } = give(of([folder(777_777), folder(100_005, { change: 5, value: { name: "new", parentId: null, deleted: false } })]), mine, "bad", "phone");
		assert.deepEqual([full, organization.folders.length, organization.folders.find((f) => f.id === folder(100_005).id)!.value.name], [1, mine.folders.length, "new"]);
		const honest = give(of([folder(888_888)]), mine, "good", "phone").organization;
		assert.deepEqual([honest.folders.length, honest.folders.at(-1)!.carrier], [mine.folders.length + 1, "good"]);
	});
	it("only `relayed` travels, and it is not in the hash", () => {
		const all = of([folder(1), folder(2, { carrier: "p" }), folder(3, { carrier: "p", relayed: true })]);
		assert.deepEqual(wireOrganization(all).folders, [folder(1), folder(2, { relayed: true }), folder(3, { relayed: true })]);
		assert.equal(organizationHash(all), organizationHash(of(all.folders.map((f) => asOwn<SyncFolder>(f)))));
	});
	it("a name with many control characters or halves of a pair fits in the body", () => {
		for (const bad of ["\u0001".repeat(300), "\uD800".repeat(300), ` ${" ".repeat(300)}a`]) {
			const phone = give(of([folder(1, { value: { name: bad, parentId: null, deleted: false } })]), emptyOrganization(), "p", "phone").organization;
			const next = give(phone, emptyOrganization(), "mac", "computer").organization;
			assert.ok(Buffer.byteLength(JSON.stringify(next.folders[0]!.value.name)) <= 602);
			assert.equal(organizationHash(next), organizationHash(phone));
		}
	});
	it("the places of the notes have the same rule", () => {
		const place = (i: number, carrier?: string) => ({ id: `src_${i.toString(16).padStart(12, "0")}`, value: { folderId: null }, change: 1, by: "phone" as const, ...(carrier ? { carrier } : {}) });
		const phone = { folders: [], placements: [...list(places, (i) => place(i, "bad")), place(900_000)] };
		const { organization } = give(phone, emptyOrganization(), "p", "phone");
		assert.deepEqual([organization.placements.length, organization.placements.at(-1)!.id], [places, place(900_000).id]);
	});
});

// ─── The lessons ─────────────────────────────────────────────────────────────

const lesson = (ids: string, extra: Partial<SyncVersion> = {}) =>
	version(
		ids.split(" ").map((id) => user(id)),
		extra,
	);
const record = (id: string, messageIds: string[], extra: Partial<WireDelete> = {}): WireDelete => ({ id, family: L, messageIds, mode: "delete-nodes", cancelled: false, ...extra });
const merge = (mine: SyncFamily | null, carrier: string, versions: SyncVersion[], deletes: WireDelete[] = [], from: DeviceKind = "phone", others: SyncFamily[] = [], id = L) =>
	mergeFamily(id, mine, parseFamily(sent({ versions, deletes }), id, from), arrival(carrier, from), () => others);
/** `to` gets all that `from` has. */
const give = (from: SyncFamily, to: SyncFamily | null, carrier: string, kind: DeviceKind) =>
	merge(
		to,
		carrier,
		versionsToSend(from).map((v) => wireVersion(v, kind)),
		wireDeletes(from),
		kind,
	);

describe("the delete records", () => {
	const max = SYNC_LIMITS.deletes;
	const own = () => newFamily(L, [lesson("a b")]);
	const lies = (n: number, prefix = "f", cancelled = true) => list(n, (i) => record(`${prefix}${i}`, ["a", "b", `x${i}`], { cancelled }));
	it("1,000 cancelled records that have all messages do not stop the delete of the learner", () => {
		for (const kind of ["phone", "computer"] as const) {
			const full = merge(own(), "bad", [], lies(max), "computer").family;
			let second = give(full, own(), "p", kind).family;
			assert.equal(second.versions.length, 1);
			const gone = deleteVersion(full, full.versions[0]!, "delete-nodes", "mine", clock(kind));
			second = give(gone, second, "p", kind).family;
			assert.deepEqual([second.versions.length, second.trash.length], [0, 1]);
			assert.equal(familyHash(second), familyHash(gone));
		}
	});
	it("a real delete comes in also when its device is full, and an old record still gets `cancelled`", () => {
		let mine = own();
		for (const prefix of ["f", "g", "h"]) mine = merge(mine, "bad", [], lies(max, prefix, true)).family;
		assert.equal(mine.deletes.length, 2 * max);
		const next = merge(mine, "bad", [], [record("lie", ["zz"]), record("true", ["a", "b"])]);
		assert.deepEqual([next.full, next.family.trash.length, next.family.deletes.at(-1)!.id], [1, 1, "true"]);
		// A second one deletes nothing more.
		assert.equal(merge(next.family, "bad", [], [record("again", ["a", "b"])]).full, 1);
		assert.equal(merge(next.family, "bad", [], [record("true", ["a", "b"], { cancelled: true })]).family.versions.length, 1);
	});
	it("the record that deleted the lesson here travels before the other records of its device", () => {
		const mine = merge(merge(own(), "bad", [], lies(max)).family, "bad", [], [record("true", ["a", "b"])]).family;
		const wire = wireDeletes(mine);
		assert.deepEqual([wire.length <= max, wire.at(-1)!.id], [true, "true"]);
		assert.equal(give(mine, own(), "p", "computer").family.trash.length, 1);
	});
	it("a record that stopped a lesson on its arrival travels, so the two devices agree", () => {
		const full = merge(null, "bad", [], lies(max), "computer").family;
		const phone = merge(full, "bad", [], [record("lie", ["a", "b"])], "computer").family;
		assert.equal(
			wireDeletes(phone).some((r) => r.id === "lie"),
			false,
		);
		const next = give(own(), phone, "mac", "computer").family;
		assert.deepEqual([next.versions.length, next.trash.length, wireDeletes(next).some((r) => r.id === "lie")], [0, 0, true]);
		assert.equal(give(next, own(), "p", "phone").family.trash.length, 1);
	});
	it("records with an effect stay in the limits of the parser", () => {
		// Each record deletes a lesson of the learner, and it has 4,900 other ids.
		let mine = newFamily(
			L,
			list(120, (i) => lesson(`a v${i}`)),
		);
		for (const carrier of ["bad", "worse"])
			mine = merge(
				mine,
				carrier,
				[],
				list(60, (i) => record(`${carrier}${i}`, ["a", `v${carrier === "bad" ? i : 60 + i}`, ...list(4900, (k) => `x${i}_${k}`)])),
			).family;
		assert.equal(mine.versions.length, 0);
		const wire = parseDeletes(sent(wireDeletes(mine)), L);
		assert.ok(wire.length < 120 && leftOut(mine).tooMany === 120 - wire.length);
		assert.deepEqual(
			["bad", "worse"].map((name) => wire.filter((r) => r.id.startsWith(name)).length),
			[Math.floor(wire.length / 2), Math.ceil(wire.length / 2)],
		);
	});
	it("a device cannot send a version to get place for its own records", () => {
		let mine = own();
		for (const prefix of ["x", "y"]) mine = merge(mine, "bad", [], lies(max, prefix)).family;
		const next = merge(
			mine,
			"bad",
			list(20, (i) => lesson(`a n${i}`)),
			list(20, (i) => record(`n${i}`, ["a", `n${i}`])),
		);
		assert.deepEqual([next.full, next.family.deletes.length], [20, 2 * max]);
	});
	it("the record of a lesson that is too long does not stop the family", () => {
		const mine = {
			...own(),
			deletes: [
				{
					...record(
						"long",
						list(SYNC_LIMITS.messages + 1, (i) => `m${i}`),
					),
					heldIds: [],
				},
			],
		};
		assert.deepEqual([wireDeletes(mine), leftOut(mine).tooMany], [[], 1]);
	});
	it("the message ids count too", () => {
		const ids = list(SYNC_LIMITS.messages, (i) => `x${i}`);
		const full = merge(
			own(),
			"bad",
			[],
			list(SYNC_LIMITS.deleteIds / ids.length, (i) => record(`f${i}`, ids)),
		).family;
		const next = merge(full, "bad", [], [record("one", ["x"])]).family;
		assert.deepEqual([next.deletes.length, wireDeletes(next).length < next.deletes.length], [full.deletes.length + 1, true]);
	});
	it("a restore cancels each false delete on the other device, also when the lists are full", () => {
		const attack = [...lies(max / 2), ...lies(max / 4, "g", false).map((r) => ({ ...r, messageIds: ["a", "b", r.id] }))];
		const [phone, mac] = (["phone", "computer"] as const).map((from) => merge(own(), "bad", [], attack, from).family);
		let back = restoreVersion(phone!, phone!.trash[0]!.version, clock("phone"));
		for (const prefix of ["x", "y"]) back = merge(back, "bad", [], lies(max, prefix), "computer").family;
		const second = give(back, mac!, "p", "phone").family;
		assert.deepEqual([second.versions.length, second.trash.length], [1, 0]);
		// The next device gets it too.
		assert.equal(give(second, merge(own(), "bad", [], attack, "computer").family, "mac", "computer").family.versions.length, 1);
	});
	it("records for lessons that were never here have one limit together, and they stop nothing else", () => {
		const name = (i: number) => `chat_a${i}_feff23b6`;
		const families: SyncFamily[] = [];
		const add = (id: string, carrier: string, n: number) => {
			const result = merge(
				null,
				carrier,
				[],
				list(n, (i) => record(`d${i}`, ["x"], { family: id })),
				"phone",
				families,
				id,
			);
			families.push(result.family);
			return result.full;
		};
		for (let i = 0; i < (2 * SYNC_LIMITS.strangeDeletes) / max; i++) assert.equal(add(name(i), "bad", max), 0);
		assert.deepEqual([add(name(500), "bad", 3), families.at(-1)!.deletes.length], [3, 0]);
		assert.equal(add(name(501), "good", 1), 0);
		assert.equal(families.every(isStrange), true);
		// For a lesson that is here, the record comes in.
		assert.equal(merge(newFamily(name(502), [lesson("a")]), "bad", [], [record("d", ["a"], { family: name(502) })], "phone", families, name(502)).family.trash.length, 1);
	});
});

describe("the place for records with an effect", () => {
	const max = short("deletes", 20);
	it("the records with an effect have a limit too", () => {
		let mine = newFamily(L, [lesson("a b")]);
		for (const prefix of ["x", "y"])
			mine = merge(
				mine,
				"bad",
				[],
				list(max, (i) => record(`${prefix}${i}`, ["a", "b", `x${i}`], { cancelled: true })),
			).family;
		// Each request deletes the lesson again and cancels the last delete.
		for (let i = 0; i < 2 * max + 5; i++)
			mine = { ...mine, deletes: unionDeletes(mine.deletes, [record(`e${i}`, ["a", "b"], { cancelled: false })], "bad", mine.versions, [new Intake(() => mine.deletes, BUDGETS.deletes, "bad")]).map((r) => ({ ...r, cancelled: true })) };
		assert.equal(mine.deletes.length, 4 * max);
	});
});

describe("the versions of a lesson", () => {
	const forks = (n: number, prefix: string) => list(n, (i) => lesson(`a ${prefix}${i}`));
	const max = SYNC_LIMITS.versions;
	it("a hostile device fills only its own place, and the others still arrive", () => {
		let mine = newFamily(L, [lesson("a own")]);
		for (const prefix of ["x", "y", "z"]) mine = merge(mine, "bad", forks(max, prefix)).family;
		assert.equal(mine.versions.length, 2 * max + 1);
		const next = merge(mine, "bad", [lesson("a new"), lesson("a own more"), lesson("a x1 more")]);
		assert.deepEqual([next.full, next.family.versions.length], [1, mine.versions.length]);
		assert.ok(next.family.versions.some((v) => idsOf(v) === "a own more" && v.carrier === undefined));
		assert.equal(merge(mine, "good", [lesson("a true")]).family.versions.length, mine.versions.length + 1);
	});
	it("many copies of the lesson of the learner do not count as lessons of the learner", () => {
		const next = merge(newFamily(L, [lesson("a")]), "bad", forks(max, "x")).family;
		assert.deepEqual([next.versions.length, next.versions.filter((v) => v.carrier === undefined).length], [max, 1]);
	});
	it("an entry of the app at the end does not change the mark of a lesson", () => {
		const next = merge(newFamily(L, [lesson("a b")]), "bad", [version([user("a"), user("b"), failed("c")])]).family;
		assert.deepEqual([next.versions.length, idsOf(next.versions[0]), next.versions[0]!.carrier], [1, "a b c", undefined]);
		const foreign = merge(merge(null, "good", [lesson("a b")]).family, "bad", [version([user("a"), user("b"), failed("c")])]).family;
		assert.equal(foreign.versions[0]!.carrier, "good");
	});
	it("a lesson of the learner keeps its mark when a request deletes the version that continues it", () => {
		const next = merge(newFamily(L, [lesson("a own")]), "bad", [lesson("a own x"), lesson("a own y")], [record("r", ["a", "own", "x"], { mode: "preserve-graph" })]).family;
		assert.deepEqual(next.versions.map((v) => [idsOf(v), v.carrier]), [["a own y", undefined]]);
	});
	it("two versions that continue one known version: the second one is new", () => {
		let mine = newFamily(L, []);
		for (const prefix of ["x", "y"]) mine = merge(mine, "bad", forks(max, prefix)).family;
		const next = merge(
			mine,
			"bad",
			forks(max, "x").flatMap((v, i) => (i < 20 ? [lesson(`${idsOf(v)} 1`), lesson(`${idsOf(v)} 2`)] : [])),
		);
		assert.deepEqual([next.full, next.family.versions.length], [20, 2 * max]);
	});
	it("the version of the learner travels also through a phone that is full", () => {
		const phone = merge(newFamily(L, [lesson("a own")]), "bad", forks(max, "x"), [], "computer").family;
		const wire = versionsToSend(phone);
		assert.deepEqual([wire.length, wire.some((v) => idsOf(v) === "a own")], [max, true]);
		const second = give(phone, null, "p", "phone").family;
		assert.deepEqual([second.versions.length, familyHash(second)], [wire.length, familyHash(phone)]);
		// What the learner changes on this device is an own version.
		const x = phone.versions.at(-1)!;
		assert.equal(renameVersion(x, "new", clock()).carrier, undefined);
	});
	it("a version, a side chat and a usage line keep the mark, and the marks are not in the hash", () => {
		const first = merge(null, "p", [lesson("a", { sideChats: [thread("t", "a", ["1"])], turns: [turn("u", "a")] })]).family;
		const second = give(first, null, "mac", "computer").family.versions[0]!;
		for (const item of [second, second.sideChats[0]!, second.turns[0]!]) assert.deepEqual([item.carrier, item.relayed], ["mac", true]);
		assert.equal(JSON.stringify(wireVersion(second, "phone")).includes("carrier"), false);
		assert.equal(familyHash({ versions: [second], deletes: [] }), familyHash(first));
		const more = merge(first, "q", [lesson("a b", { sideChats: [thread("t", "a", ["1", "2"])] })]).family.versions[0]!;
		assert.deepEqual([more.carrier, more.sideChats[0]!.carrier, more.sideChats[0]!.messages.length], ["p", "p", 2]);
	});
});

describe("the side chats and the usage lines", () => {
	const full = (n: number, prefix: string): Partial<SyncVersion> => ({
		sideChats: list(Math.min(n, SYNC_LIMITS.sideChats), (i) => thread(`t${prefix}${i}`, "a", [])),
		turns: list(n, (i) => turn(`u${prefix}${i}`, "a")),
		extractions: list(n, (i) => extraction(1 + i + prefix.charCodeAt(0) * 100_000)),
	});
	it("a full list from a hostile device does not stop the lesson or the side chat of the learner", () => {
		let mine = newFamily(L, [lesson("a", { sideChats: [thread("own", "a", ["1"])] })]);
		for (const prefix of ["x", "y", "z"]) mine = merge(mine, "bad", [lesson("a", full(SYNC_LIMITS.usageLines, prefix))]).family;
		const [v] = mine.versions;
		assert.equal(v!.sideChats.length, 2 * SYNC_LIMITS.sideChats + 1);
		assert.ok(Math.max(v!.turns.length, v!.extractions.length) <= 2 * SYNC_LIMITS.usageLines);
		v!.sideChats.push(thread("later", "a", ["1"]));
		const second = give(mine, null, "mac", "computer").family;
		assert.deepEqual(
			["own", "later"].map((id) => second.versions[0]!.sideChats.some((t) => t.id === id)),
			[true, true],
		);
		assert.equal(familyHash(second), familyHash(mine));
		assert.ok(itemsToSend(v!).turns.length <= SYNC_LIMITS.usageLines);
	});
	it("the bytes of the side chats count", () => {
		const text = "x".repeat(900_000);
		const chats = (n: number, prefix: string) => ({ sideChats: list(n, (i) => ({ ...thread(`t${prefix}${i}`, "a", []), messages: [{ id: "m", role: "user" as const, text, at: iso(1) }] })) });
		let mine = newFamily(L, [lesson("a")]);
		for (const prefix of ["x", "y", "z"]) mine = merge(mine, "bad", [lesson("a", chats(9, prefix))]).family;
		assert.ok(Buffer.byteLength(JSON.stringify(wireVersion(mine.versions[0]!, "computer"))) < 5 * 1024 * 1024);
	});
	it("the messages of a side chat have marks of their own, and the learner always has a place", () => {
		const messages = (n: number, prefix: string) => list(n, (i) => `${prefix}${i}`);
		let mine = newFamily(L, [lesson("a", { sideChats: [thread("t", "a", ["1"])] })]);
		for (const prefix of ["x", "y", "z"]) mine = merge(mine, "bad", [lesson("a", { sideChats: [thread("t", "a", messages(4000, prefix))] })]).family;
		const [chat] = mine.versions[0]!.sideChats;
		assert.deepEqual([chat!.carrier, chat!.messages.length, chat!.messages.filter((m) => m.carrier === undefined).length], [undefined, 2 * SYNC_LIMITS.messages + 1, 1]);
		// A message of the learner in a side chat of another device travels before all others.
		const other = { ...thread("other", "a", messages(10, "o")), carrier: "good" };
		const v = { ...mine.versions[0]!, sideChats: [chat!, { ...other, messages: [...other.messages.map((m) => ({ ...m, carrier: "good" })), ...thread("other", "a", ["later"]).messages] }] };
		const wire = wireVersion(v, "phone").sideChats.flatMap((t) => t.messages);
		assert.deepEqual([wire.length, wire.filter((m) => !(m as Marked<object>).relayed).map((m) => m.id)], [SYNC_LIMITS.messages, ["1", "later"]]);
		assert.equal(JSON.stringify(wire).includes("carrier"), false);
	});
	it("the texts of two versions together cannot make the lesson too large", () => {
		const large = (id: string) => list(10, (i) => user(`${id}${i}`, { content: "x".repeat(900_000) }));
		const mine = merge(null, "bad", [version([user("a"), ...large("b")])]).family;
		const small = large("b").map((m) => user(m.id));
		const next = merge(mine, "bad", [version([user("a"), ...small, ...large("c")])]);
		assert.deepEqual([next.full, next.family.versions.length], [1, 1]);
		parseFamily(sent({ versions: [wireVersion(next.family.versions[0]!, "computer")], deletes: [] }), L, "computer");
	});
	it("a lesson that is too large for the other devices stays here, and the others travel", () => {
		const large = list(19, (i) => user(`b${i}`, { content: "x".repeat(990_000) }));
		const long = user("c", { content: "x".repeat(SYNC_LIMITS.textChars + 1) });
		const mine = newFamily(L, [lesson("a own"), version([user("a"), ...large]), version([user("a"), long]), version(list(SYNC_LIMITS.messages + 1, (i) => user(`m${i}`)))]);
		assert.deepEqual([versionsToSend(mine).map(idsOf), leftOut(mine)], [["a own"], { tooLarge: 3, tooMany: 0 }]);
		assert.deepEqual(give(mine, null, "p", "phone").family.versions.map(idsOf), ["a own"]);
	});
	it("a practice source does not make a lesson too large", () => {
		// The lesson is one byte below the limit without its source.
		const source = { lessonChatId: L, stepIds: list(5, (i) => `${i}${"s".repeat(199)}`) };
		const text = (size: number) => [...list(17, (i) => user(`b${i}`, { content: "x".repeat(999_000) })), user("c", { content: "x".repeat(size) })];
		let size = 900_000;
		for (let part = 450_000; part >= 1; part = Math.floor(part / 2)) size += isLessonSize(text(size + part)) ? part : -part;
		while (!isLessonSize(text(size))) size--;
		const first = merge(null, "bad", [version([user("b0")], { kind: "practice", practiceSource: source })]).family;
		const next = merge(first, "bad", [version(text(size))]).family;
		assert.deepEqual([next.versions[0]!.messages.length, next.versions[0]!.practiceSource], [18, source]);
		assert.equal(give(next, null, "mac", "computer").family.versions.length, 1);
	});
	it("a device has a limit for its other texts", () => {
		const messages = (text: string) => list(12, (i) => user(`m${i}`, { content: text }));
		let mine = newFamily(L, [version(messages("true"))]);
		for (let part = 0; part < 4; part++) {
			const body = messages("true").map((m, i) => (Math.floor(i / 3) === part ? user(m.id, { content: "x".repeat(999_000) }) : m));
			for (const carrier of ["bad", "good"]) mine = merge(mine, carrier, [version(body)]).family;
		}
		assert.deepEqual(
			["bad", "good"].map((carrier) => mine.otherTexts.filter((other) => other.carrier === carrier).length),
			[12, 12],
		);
		assert.ok(
			cutToBudget(
				mine.otherTexts.map((other) => ({ ...other, carrier: "x" })),
				BUDGETS.otherTexts,
			).cut > 0,
		);
	});
	it("pictures with new ids do not fill the lesson of the learner", () => {
		const images = (n: number, prefix: string) => Object.fromEntries(list(n, (i) => [prefix + i.toString(16).padStart(63, "0"), { mimeType: "image/png" as const, data: "", width: 1, height: 1 }]));
		let mine = newFamily(L, [lesson("a", { imageSnapshots: images(10, "a") })]);
		for (const prefix of ["b", "c"]) mine = merge(mine, "bad", [lesson("a", { imageSnapshots: images(4000, prefix) })]).family;
		assert.equal(Object.keys(mine.versions[0]!.imageSnapshots!).length, 8010);
		mine = merge(mine, "bad", [lesson("a", { imageSnapshots: images(4000, "d") })]).family;
		assert.equal(Object.keys(mine.versions[0]!.imageSnapshots!).length, 2 * SYNC_LIMITS.messages + 10);
		const wire = Object.keys(wireVersion(mine.versions[0]!, "computer").imageSnapshots!);
		assert.deepEqual([wire.length, wire.filter((id) => id.startsWith("a")).length], [SYNC_LIMITS.messages, 10]);
	});
});

// ─── The graph ───────────────────────────────────────────────────────────────

describe("the graph", () => {
	const max = short("graph", 5000);
	const id = (n: number) => `n_${n.toString(16).padStart(12, "0")}`;
	const node = (n: number, extra: Partial<Marked<GraphNode>> = {}): Marked<GraphNode> => ({ id: id(n), name: "n", statement: "s", aliases: [], createdAt: iso(1), provenance: [{ chatId: L, messageId: "m" }], ...extra });
	const lines = (nodes: Marked<GraphNode>[]): GraphLines => ({ nodes, chains: [], coverage: [], checkpoints: [] });
	const receive = (raw: object, mine: GraphLines, carrier = "mac") => receiveGraph(sent(raw), { lines: mine, notes: [] }, { from: "computer", carrier, now: NOW, familyOf: () => undefined, removed: { ids: [], notes: [] } });
	it("many aliases in a few lines do not stop the graph of the learner", () => {
		const words = list(SYNC_LIMITS.aliases, () => "");
		let mine = lines([node(1)]);
		for (let body = 1; body <= 3; body++) mine = receive(wireGraph(lines(list(1500, (i) => node(10_000 * body + i, { aliases: words }))), []), mine, "bad").lines;
		const wire = wireGraph({ ...mine, nodes: [...mine.nodes, node(2)] }, []);
		assert.ok((wire.cut ?? 0) > 0);
		const phone = receive(wire, lines([]));
		assert.deepEqual(
			[1, 2].map((n) => phone.lines.nodes.some((line) => line.id === id(n))),
			[true, true],
		);
		assert.equal(phone.skipped.length, 0);
	});
	it("a line that had no place is not lost, and it never counts as a line of the learner", () => {
		const bad = list(max, (i) => node(i, { carrier: "bad" }));
		const phone = receive(wireGraph(lines(bad), []), lines([])).lines;
		// Now a second device needs one half of the place.
		const wire = wireGraph(lines([...bad, ...list(max, (i) => node(200_000 + i, { carrier: "worse" }))]), []);
		const next = receive(wire, phone).lines;
		assert.equal(
			next.nodes.every((line) => line.carrier === "mac" && line.relayed && !line.sendBack),
			true,
		);
		assert.equal(wireGraph(next, [], undefined, "mac").nodes.length, 0);
		// The computer did not have a place for a line of the phone. This starts no new transfer.
		const own = wireGraph(lines([node(500_000)]), []);
		const state = graphStateAfter(own, null, own, { skipped: [], hash: "h", got: receive(wire, phone) }, () => undefined, NOW);
		assert.equal(
			graphToSend(own, state, () => undefined, NOW),
			null,
		);
	});
	it("an erased line goes back to its computer and keeps its mark", () => {
		const phone = receive(wireGraph(lines([node(1), node(2)]), []), lines([])).lines;
		const next = receive(wireGraph(lines([node(1)]), []), phone).lines;
		assert.deepEqual(
			next.nodes.map((line) => [line.carrier, line.sendBack]),
			[
				["mac", undefined],
				["mac", true],
			],
		);
		assert.deepEqual(wireGraph(next, [], undefined, "mac").nodes, [node(2, { relayed: true })]);
	});
	it("a line over the limit of its device has the reason `full`, and the others pass", () => {
		let mine = lines([]);
		for (let body = 1; body <= 2; body++) mine = receive({ ...wireGraph(lines(list(max, (i) => node(200_000 * body + i))), []) }, mine, "bad").lines;
		const over = receive(wireGraph(lines([node(200_001), node(9)]), []), mine, "bad");
		assert.deepEqual(
			over.skipped.map((line) => line.reason),
			["full"],
		);
		assert.equal(receive(wireGraph(lines([node(9)]), []), mine, "good").skipped.length, 0);
		// What a device passes on has its own place.
		assert.equal(receive(wireGraph(lines([node(9, { carrier: "x" })]), []), mine, "bad").skipped.length, 0);
	});
	it("a long removal list keeps the last deletes, and the marks are not in the hash", () => {
		const ids = list(SYNC_LIMITS.graphLines + 5, id);
		assert.deepEqual([wireGraph(lines([]), [], { ids, notes: [] }).removed.ids.length, wireGraph(lines([]), [], { ids, notes: [] }).removed.ids.at(-1)], [SYNC_LIMITS.graphLines, ids.at(-1)]);
		assert.equal(graphHash(wireGraph(lines([node(1, { carrier: "p" })]), [])), graphHash(wireGraph(lines([node(1)]), [])));
	});
});

it("the fullest lists of a hostile device fit in one body", () => {
	const MB = 1024 * 1024;
	const wide = "字".repeat(200);
	const hex = (i: number) => i.toString(16).padStart(12, "0");
	const folders = list(SYNC_LIMITS.folders, (i): SyncFolder => ({ id: `folder_00000000-0000-0000-0000-${hex(i)}`, createdAt: iso(1), value: { name: wide, parentId: null, deleted: false }, change: 1, by: "phone", carrier: "bad" }));
	const placements = list(SYNC_LIMITS.places, (i) => ({ id: `src_${hex(i)}`, value: { folderId: folders[0]!.id, name: wide }, change: 1, by: "phone" as const, carrier: "bad" }));
	const organization = JSON.stringify(wireOrganization({ folders, placements }));
	assert.ok(Buffer.byteLength(organization) <= 26 * MB);
	parseOrganization(JSON.parse(organization));
	for (const aliases of [[], list(900, () => ""), ["字".repeat(5000)]]) {
		const nodes = list(aliases.length === 0 ? SYNC_LIMITS.graphLines : 4000, (i) => ({ id: `n_${hex(i)}`, name: "n", statement: "s", aliases, createdAt: iso(1), provenance: [{ chatId: L, messageId: "m" }], carrier: "bad" }));
		const removed = { ids: list(SYNC_LIMITS.graphLines, (i) => `n_${hex(900_000 + i)}`), notes: list(SYNC_LIMITS.removedNotes, (i) => ({ id: `src_${hex(i)}`, importedAt: iso(1) })) };
		const graph = JSON.stringify(wireGraph({ nodes, chains: [], coverage: [], checkpoints: [] }, [], removed));
		assert.ok(Buffer.byteLength(graph) <= SYNC_LIMITS.graphBytes, String(Buffer.byteLength(graph) / MB));
		assert.equal(receiveGraph(JSON.parse(graph), { lines: { nodes: [], chains: [], coverage: [], checkpoints: [] }, notes: [] }, { from: "computer", carrier: "mac", now: NOW, familyOf: () => undefined, removed: { ids: [], notes: [] } }).skipped.length, 0);
	}
});

describe("the ledger", () => {
	const max = short("ledger", 1000);
	it("the ledger of a computer with too many lines from a phone still brings the results of the learner", () => {
		const line = (i: number, device?: string) => ({ type: "completed" as const, lessonChatId: L, stepId: `s${i}`, at: iso(1), ...(device ? { device } : {}) });
		const events = [...list(max + 10, (i) => line(i, "bad")), line(900_000)];
		const wire = parseLedger(sent(wireLedger(events)), NOW);
		assert.deepEqual([wire.length, wire.at(-1)], [max, line(900_000)]);
		let mine = newLedgerLines(
			[],
			list(max, (i) => line(i)),
			"mac",
		);
		mine = [
			...mine,
			...newLedgerLines(
				mine,
				list(max, (i) => line(200_000 + i)),
				"mac",
			),
		];
		assert.deepEqual([newLedgerLines(mine, [line(1), line(900_000)], "mac").length, newLedgerLines(mine, [line(900_000)], "other").length, newLedgerLines(mine, [line(900_000, "phone")], "mac").length], [0, 1, 1]);
	});
});
