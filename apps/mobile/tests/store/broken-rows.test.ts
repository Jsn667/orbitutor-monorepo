/**
 * One row of the store that cannot be read (ADR 0005, slice S3). It stays in the
 * store, it does not stop the other lessons and computers, and its error has a
 * code and no text of the learner.
 */
import type { GraphNode } from "@/lib/shared";
import { LessonUnavailableError } from "@/store/family-store";

import { makeTestStore } from "../helpers/local-store";
import {
	body,
	DAY,
	deleteOf,
	dump,
	FAMILY,
	iso,
	MAC,
	MAC_2,
	NOW,
	OTHER,
	users,
	version,
	type TestStore,
} from "../helpers/sync-records";

let store: TestStore;
beforeEach(() => {
	store = makeTestStore();
});
afterEach(() => store.close());

const lesson = (...ids: string[]) => {
	const { id } = store.chats.createChat("Mine");
	store.chats.saveMessages(id, users(...ids));
	return id;
};
const BROKEN = ["x", "null", "[]", "3", "{}"];

describe.each(BROKEN)("a lesson with a row that has the text %s", (text) => {
	it.each([
		["messages", "UPDATE messages SET json = ? WHERE chat_id = ?"],
		["delete_records", "UPDATE delete_records SET json = ? WHERE family_id = ?"],
		["other_texts", "UPDATE other_texts SET json = ? WHERE family_id = ?"],
	])("is not readable, and nothing changes it (%s)", (_table, change) => {
		const id = lesson("a", "b");
		const raw = body(
			[version([{ ...users("a")[0]!, content: "other" } as never])],
			[deleteOf(id, ["z"])],
		);
		store.sync.families.receive(id, raw, MAC);
		expect(store.db.run(change, text, id).changes).toBeGreaterThan(0);
		const before = dump(store);
		expect(store.sync.families.read(id)).toEqual({ state: "unreadable" });
		expect(store.sync.families.receive(id, raw, MAC)).toEqual({ ok: false, refusal: "unreadable" });
		let error: unknown;
		try {
			store.sync.families.change(id, (family) => family);
		} catch (e) {
			error = e;
		}
		expect(error).toBeInstanceOf(LessonUnavailableError);
		expect(error).toMatchObject({ state: "unreadable" });
		expect(dump(store)).toEqual(before);
	});

	it("in the Trash does not stop the restore, the OK, the day or the empty Trash of another one", () => {
		const [bad, newer, good] = [lesson("a"), lesson("n"), lesson("b", "c")];
		for (const [i, id] of [bad, newer, good].entries())
			store.sync.families.receive(
				id,
				body([], [deleteOf(id, [["a"], ["n"], ["b", "c"]][i]!)]),
				MAC,
			);
		store.db.run("UPDATE lesson_trash SET json = ? WHERE family_id = ?", text, bad);
		store.chats.importChat(
			{ id: newer, title: "N", createdAt: "x", updatedAt: "x", messages: users("n") },
			"local",
		);
		store.db.run("UPDATE chats SET version = 99 WHERE id = ?", newer);
		const badRow = () => store.db.all("SELECT * FROM lesson_trash WHERE family_id = ?", bad);
		const before = badRow();
		const skipped = [
			{ family: bad, reason: "unreadable" },
			{ family: newer, reason: "newer" },
		];
		const all = store.sync.families.trash();
		expect(all).toHaveLength(3);
		const sorted = (list: { family: string }[]) =>
			[...list].sort(
				(a, b) => [bad, newer, good].indexOf(a.family) - [bad, newer, good].indexOf(b.family),
			);

		expect(sorted(store.sync.families.startTrashDays(all))).toEqual(skipped);
		const days = () =>
			Object.fromEntries(store.sync.families.trash().map((t) => [t.family, t.daysLeft]));
		expect(days()).toEqual({ [bad]: null, [newer]: null, [good]: 30 });
		expect(store.sync.passTrashDay("2026-11-24")).toBe(true);
		expect(days()[good]).toBe(29);
		expect(sorted(store.sync.families.restore(all))).toEqual(skipped);
		expect(store.chats.getChat(good)!.messages).toHaveLength(2);

		store.chats.deleteChat(good);
		expect(sorted(store.sync.emptyTrash())).toEqual(skipped);
		expect(days()).toEqual({ [bad]: null, [newer]: null });
		expect(badRow()).toEqual(before);
	});

	it("whose days end keeps its row, and the others leave", () => {
		const [bad, good] = [lesson("a"), lesson("b")];
		for (const id of [bad, good]) store.chats.deleteChat(id);
		store.db.run("UPDATE lesson_trash SET days_left = 1");
		store.db.run("UPDATE lesson_trash SET json = ? WHERE family_id = ?", text, bad);
		store.sync.passTrashDay("2026-11-24");
		expect(store.sync.families.trash().map((t) => t.family)).toEqual([bad]);
	});
});

describe.each([
	["a wrong part in a list", (v: object) => ({ ...v, turns: [null], extractions: [null] })],
	["no time", ({ createdAt: _made, ...v }: { createdAt?: string }) => v],
])("a version in the Trash with %s", (_name, damage) => {
	it("stops no other lesson", () => {
		const [bad, good] = [lesson("a"), lesson("b")];
		for (const id of [bad, good]) store.chats.deleteChat(id);
		const badRow = () =>
			store.db.first<{ json: string }>("SELECT * FROM lesson_trash WHERE family_id = ?", bad)!;
		store.db.run(
			"UPDATE lesson_trash SET json = ? WHERE family_id = ?",
			JSON.stringify(damage(JSON.parse(badRow().json))),
			bad,
		);
		const before = badRow();
		expect(store.sync.families.restore(store.sync.families.trash())).toEqual([
			{ family: bad, reason: "unreadable" },
		]);
		expect(badRow()).toEqual(before);
		expect(store.chats.getChat(bad)).toBeNull();
		expect(store.chats.getChat(good)!.messages).toHaveLength(1);
	});
});

it("a restore says which versions are gone, and brings the others back", () => {
	const id = lesson("a");
	store.chats.deleteChat(id);
	const [here] = store.sync.families.trash();
	const old = { family: id, key: "old" };
	const before = dump(store);
	expect(store.sync.families.restore([old])).toEqual([{ family: id, reason: "missing" }]);
	expect(dump(store)).toEqual(before);
	expect(store.sync.families.restore([old, here!])).toEqual([{ family: id, reason: "missing" }]);
	expect(store.chats.getChat(id)!.messages).toHaveLength(1);
});

it("a broken delete record does not stop the removal of its computer", () => {
	store.sync.families.receive(OTHER, body([], [deleteOf(OTHER, ["z"])]), MAC);
	store.sync.families.receive(FAMILY, body([], [deleteOf(FAMILY, ["y"])]), MAC);
	const text = JSON.stringify({ carrier: MAC.carrier });
	store.db.run("UPDATE delete_records SET json = ? WHERE family_id = ?", text, OTHER);
	store.sync.removeComputer(MAC.carrier);
	expect(store.db.all("SELECT json FROM delete_records")).toEqual([{ json: text }]);
});

it("a restore says which lessons are not in the Trash any more", () => {
	expect(store.sync.families.restore([{ family: OTHER, key: "k" }])).toEqual([
		{ family: OTHER, reason: "missing" },
	]);
});

it("a full disk stops a restore, and nothing changes", () => {
	const ids = [lesson("a"), lesson("b")];
	for (const id of ids) store.chats.deleteChat(id);
	const before = dump(store);
	const run = store.db.run.bind(store.db);
	let lessons = 0;
	const spy = jest.spyOn(store.db, "run").mockImplementation((source, ...params) => {
		// The first lesson is back already.
		if (source.startsWith("INSERT INTO chats ") && ++lessons === 2)
			throw new Error("database or disk is full");
		return run(source, ...params);
	});
	expect(() => store.sync.families.restore(store.sync.families.trash())).toThrow("full");
	spy.mockRestore();
	expect(dump(store)).toEqual(before);
});

it("a broken delete record of an unknown lesson does not stop another lesson", () => {
	store.sync.families.receive(OTHER, body([], [deleteOf(OTHER, ["z"])]), MAC);
	store.db.run("UPDATE delete_records SET json = 'null'");
	expect(
		store.sync.families.receive(FAMILY, body([], [deleteOf(FAMILY, ["y"])]), MAC),
	).toMatchObject({ ok: true });
});

const idea = (n: number): GraphNode => ({
	id: `n_${String(n).padStart(12, "0")}`,
	name: `Idea ${n}`,
	statement: "S",
	aliases: [],
	createdAt: iso(NOW - DAY),
	provenance: [{ chatId: FAMILY, messageId: "a" }],
});
const graph = (extra: object = {}) => ({
	nodes: [],
	chains: [],
	coverage: [],
	checkpoints: [],
	notes: [],
	removed: { ids: [], notes: [] },
	...extra,
});
const names = () => store.graph.readNodes().map((n) => n.name);
const STATE = { mine: "m", theirs: "t", skipped: [] };

describe.each(BROKEN)("a row of a computer that has the text %s", (text) => {
	const breakRow = (table: string, computer = "mac-1") =>
		expect(
			store.db.run(`UPDATE ${table} SET json = ? WHERE computer_id = ?`, text, computer).changes,
		).toBe(1);

	it("a broken removal list does not stop another computer, and the next sync repairs it", () => {
		const removed = graph({ removed: { ids: [idea(1).id], notes: [] } });
		store.sync.graph.receive(removed, MAC);
		store.sync.graph.saveState("mac-1", STATE);
		breakRow("removal_lists");
		expect(store.sync.brokenRows()).toEqual([{ table: "removal_lists", computer: "mac-1" }]);
		// The second computer still has the idea. It can come back until the first one syncs again.
		store.sync.graph.receive(graph({ nodes: [idea(1), idea(2)] }), MAC_2);
		expect(names()).toEqual(["Idea 1", "Idea 2"]);
		// No state: the next sync with the first computer gets its graph and its list again.
		expect(store.sync.graph.state("mac-1")).toBeNull();
		store.sync.graph.receive(removed, MAC);
		store.sync.graph.saveState("mac-1", STATE);
		expect(names()).toEqual(["Idea 2"]);
		expect(store.sync.graph.trash()).toHaveLength(1);
		expect(store.sync.brokenRows()).toEqual([]);
		expect(store.sync.graph.state("mac-1")).toEqual(STATE);
	});

	it("a broken removal list does not stop a restore", () => {
		store.graph.appendNode(idea(1));
		store.sync.graph.receive(graph({ removed: { ids: [idea(1).id], notes: [] } }), MAC);
		breakRow("removal_lists");
		store.sync.graph.restore(store.sync.graph.trash().map(({ id }) => id));
		expect(names()).toEqual(["Idea 1"]);
	});

	it("a broken state of a graph is no state, so the next sync gets the graph again", () => {
		for (const mac of ["mac-1", "mac-2"]) store.sync.graph.saveState(mac, STATE);
		breakRow("graph_states");
		expect(store.sync.brokenRows()).toEqual([{ table: "graph_states", computer: "mac-1" }]);
		expect(store.sync.graph.state("mac-1")).toBeNull();
		// Ideas leave with the Trash, and the good state gets its new value.
		store.graph.appendNode({ ...idea(1), provenance: [{ chatId: lesson("a"), messageId: "a" }] });
		store.chats.deleteChat(store.chats.listChats()[0]!.id, "delete-nodes");
		store.sync.emptyTrash();
		expect(names()).toEqual([]);
		expect(store.sync.graph.state("mac-2")).toEqual({ ...STATE, theirs: "" });
		store.sync.graph.saveState("mac-1", STATE);
		expect(store.sync.graph.state("mac-1")).toEqual(STATE);
	});

	it("broken last hashes are no hashes, so the record is compared again", () => {
		store.sync.saveSettled("mac-1", "r", { mine: "a", theirs: "b" });
		breakRow("settled_hashes");
		expect(store.sync.settled("mac-1", "r")).toBeNull();
		expect(store.sync.brokenRows()).toEqual([{ table: "settled_hashes", computer: "mac-1" }]);
	});

	it("a broken line in the Trash stays there, and the others come back", () => {
		for (const n of [1, 2]) store.graph.appendNode(idea(n));
		store.sync.graph.receive(graph({ removed: { ids: [idea(1).id, idea(2).id], notes: [] } }), MAC);
		const [first] = store.sync.graph.trash();
		store.db.run("UPDATE graph_trash SET json = ? WHERE seq = ?", text, first!.id);
		expect(store.sync.brokenRows()).toEqual([{ table: "graph_trash", computer: "mac-1" }]);
		expect(store.sync.graph.trash()).toHaveLength(1);
		store.sync.graph.restore([first!.id, ...store.sync.graph.trash().map(({ id }) => id)]);
		expect(names()).toEqual(["Idea 2"]);
		store.sync.passTrashDay("2026-11-24");
		expect(store.db.all("SELECT seq FROM graph_trash")).toEqual([{ seq: first!.id }]);
	});
});

describe.each(BROKEN)("a folder with the text %s", (text) => {
	const folder = (id: string) => ({
		id,
		createdAt: "x",
		value: { name: id, parentId: null, deleted: false },
		change: 1,
		by: "phone" as const,
	});
	const place = (id: string) => ({
		id,
		value: { folderId: null },
		change: 1,
		by: "phone" as const,
	});
	it("stays in the store after a save and a sync, and the others work", () => {
		store.sync.organization.save({
			folders: ["f1", "f2", "f3"].map(folder),
			placements: ["p1", "p2"].map(place),
		});
		store.db.run("UPDATE folders SET json = ? WHERE seq = 1", text);
		store.db.run("UPDATE note_places SET json = ? WHERE seq = 0", text);
		const { folders, placements } = store.sync.organization.read();
		expect(folders.map(({ id }) => id)).toEqual(["f1", "f3"]);
		expect(placements.map(({ id }) => id)).toEqual(["p2"]);
		store.sync.organization.save({ folders: [...folders, folder("f4")], placements });
		store.sync.organization.receive({ folders: [], placements: [] }, MAC);
		expect(store.sync.organization.read().folders.map(({ id }) => id)).toEqual(["f1", "f3", "f4"]);
		expect(store.db.all("SELECT 1 FROM folders WHERE json = ?", text)).toHaveLength(1);
		expect(store.db.all("SELECT 1 FROM note_places WHERE json = ?", text)).toHaveLength(1);
		expect(store.sync.brokenRows()).toEqual([{ table: "folders" }, { table: "note_places" }]);
	});
});

it.each(BROKEN)("a broken list of restored ideas (%s) does not stop a sync", (text) => {
	store.graph.appendNode(idea(1));
	store.sync.graph.receive(graph({ removed: { ids: [idea(1).id], notes: [] } }), MAC);
	store.sync.graph.restore(store.sync.graph.trash().map(({ id }) => id));
	store.db.run("UPDATE meta SET value = ? WHERE key = 'graph_restored'", text);
	store.db.run("UPDATE meta SET value = 'x' WHERE key = 'graph_synced'");
	expect(store.sync.brokenRows()).toEqual([{ table: "meta" }]);
	expect(store.sync.graph.hasSynced()).toBe(true);
	// The idea goes to the Trash again with a new notice. Nothing is lost.
	store.sync.graph.receive(graph({ removed: { ids: [idea(1).id], notes: [] } }), MAC);
	expect(store.sync.graph.trash()).toHaveLength(1);
});
