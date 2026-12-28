/** The knowledge graph, the ledger and the folders of the two-way sync on the phone (ADR 0005, slice S3). */
import { sync } from "lh-solo-engine";

import type { GraphChain, GraphNode } from "@/lib/shared";
import type { GraphLines, GraphSyncState } from "@orbitutor/core/sync/index";
import { hashOldLines } from "@/store/graph-sync";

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
	users,
	version,
	type TestStore,
} from "../helpers/sync-records";

const at = iso(NOW - DAY);
const idea = (n: number, extra: Partial<GraphNode> = {}): GraphNode => ({
	id: `n_${String(n).padStart(12, "0")}`,
	name: `Idea ${n}`,
	statement: `Statement ${n}`,
	aliases: [],
	createdAt: at,
	provenance: [{ chatId: FAMILY, messageId: "a" }],
	...extra,
});
const argument = (n: number, premises: number[], conclusion: number): GraphChain => ({
	id: `arg_${String(n).padStart(12, "0")}`,
	premises: premises.map((p) => idea(p).id),
	conclusion: idea(conclusion).id,
	createdAt: at,
	provenance: [{ chatId: FAMILY, messageId: "a" }],
});
const note = (n: number, importedAt = at) => ({
	id: `src_${String(n).padStart(12, "0")}`,
	filePath: "notes.md",
	importedAt,
});
const graph = (extra: object = {}) =>
	JSON.parse(
		JSON.stringify({
			nodes: [],
			chains: [],
			coverage: [],
			checkpoints: [],
			notes: [],
			removed: { ids: [], notes: [] },
			...extra,
		}),
	) as unknown;
const state = (extra: Partial<GraphSyncState> = {}): GraphSyncState => ({
	mine: "m",
	theirs: "t",
	skipped: [],
	...extra,
});

let store: TestStore;
beforeEach(() => {
	store = makeTestStore();
});
afterEach(() => store.close());

describe("graph sync", () => {
	const names = () => store.graph.readNodes().map((n) => n.name);

	it("saves and loads the mark, sendBack and the hash of each line and note", () => {
		store.graph.appendNode(idea(9));
		store.sync.graph.receive(
			graph({
				nodes: [idea(1), { ...idea(2), relayed: true }],
				chains: [argument(1, [1], 2)],
				coverage: [{ chatId: FAMILY, fp: "a".repeat(64), tokens: 1, foldedAt: at }],
				checkpoints: [{ chatId: FAMILY, foldedAt: at }],
				notes: [note(1)],
			}),
			MAC,
		);
		// The computer lost idea 1. The phone gives it back.
		store.sync.graph.receive(graph({ nodes: [idea(2)], chains: [argument(1, [1], 2)] }), MAC);
		const { lines, notes } = store.sync.graph.read();
		expect(lines.nodes).toEqual([
			idea(9),
			{ ...idea(1), carrier: "mac-1", sendBack: true },
			{ ...idea(2), carrier: "mac-1", relayed: true },
		]);
		expect(lines.chains).toEqual([{ ...argument(1, [1], 2), carrier: "mac-1" }]);
		expect(lines.coverage[0]).toMatchObject({ carrier: "mac-1", sendBack: true });
		expect(notes).toEqual([{ ...note(1), carrier: "mac-1" }]);
		for (const table of ["graph_nodes", "graph_chains", "graph_coverage", "graph_checkpoints"]) {
			const rows = store.db.all<{ json: string; hash: string }>(`SELECT json, hash FROM ${table}`);
			for (const { json, hash } of rows) {
				expect(hash).toMatch(/^[0-9a-f]{64}$/);
				expect(json).not.toMatch(/carrier|relayed|sendBack|hash/);
			}
		}
	});

	it("a saved hash is the hash that the rules calculate", () => {
		store.sync.graph.receive(graph({ nodes: [idea(1)] }), MAC);
		const { hash } = store.db.first<{ hash: string }>("SELECT hash FROM graph_nodes")!;
		expect(hash).toBe(sync.toStoredLine("nodes", idea(1)).hash);
	});

	it("a rewrite by the learner keeps the marks, the hashes and a line that no build can read", () => {
		store.sync.graph.receive(graph({ nodes: [idea(1), idea(2), idea(3)] }), MAC);
		store.db.run("INSERT INTO graph_nodes (id, json) VALUES ('', 'x')");
		const hashes = () =>
			store.db.all("SELECT seq, json, carrier, hash FROM graph_nodes ORDER BY seq");
		const [first, , third, bad] = hashes();
		store.graph.rewriteLedgers({
			nodes: store.graph.readNodes().filter((n) => n.name !== "Idea 2"),
		});
		expect(hashes()).toEqual([first, third, bad]);
		// A new order writes all lines again, with their marks.
		store.graph.rewriteLedgers({ nodes: [...store.graph.readNodes()].reverse() });
		expect(names()).toEqual(["Idea 3", "Idea 1"]);
		expect(store.graph.readNodes()[0]).toMatchObject({ carrier: "mac-1" });
		// A changed line gets a new hash.
		const [head, ...rest] = store.graph.readNodes();
		store.graph.rewriteLedgers({ nodes: [{ ...head!, aliases: ["x"] }, ...rest] });
		expect(names()).toEqual(["Idea 3", "Idea 1"]);
		const [changed] = store.db.all<{ hash: string | null }>(
			"SELECT hash FROM graph_nodes WHERE instr(json, '\"x\"') > 0",
		);
		expect(changed!.hash).toBeNull();
	});

	it("keeps two equal lines and their order", () => {
		for (const n of [1, 2, 1]) store.graph.appendNode(idea(n));
		store.graph.rewriteLedgers({ nodes: store.graph.readNodes() });
		expect(names()).toEqual(["Idea 1", "Idea 2", "Idea 1"]);
		store.graph.rewriteLedgers({ nodes: [idea(2), idea(1)] });
		expect(names()).toEqual(["Idea 2", "Idea 1"]);
	});

	it("a new import by the learner takes the mark off a note, and a usage line does not", () => {
		store.sync.graph.receive(graph({ notes: [note(1)] }), MAC);
		const mark = () => store.db.first("SELECT carrier FROM graph_sources");
		store.graph.appendSourceUsage(note(1).id, { startedAt: 1 } as never);
		expect(mark()).toEqual({ carrier: "mac-1" });
		store.graph.upsertSource({ ...note(1), importedAt: iso(NOW) });
		expect(mark()).toEqual({ carrier: null });
		expect(store.graph.readSources()[0]!.extractions).toHaveLength(1);
	});

	it("what a computer removes goes to the Trash, and a restore stays on this phone", () => {
		store.graph.appendNode(idea(1));
		store.graph.appendNode(idea(2));
		store.graph.appendChain(argument(1, [1], 2));
		store.graph.upsertSource(note(1));
		const all = graph({
			removed: { ids: [idea(1).id], notes: [{ id: note(1).id, importedAt: at }] },
		});
		store.sync.graph.receive(all, MAC);
		expect(names()).toEqual(["Idea 2"]);
		expect(store.graph.readChains()).toEqual([]);
		expect(store.graph.readSources()).toEqual([]);
		const trash = store.sync.graph.trash();
		expect(trash.map((t) => [t.kind, t.computer, t.daysLeft])).toEqual([
			["nodes", "mac-1", null],
			["chains", "mac-1", null],
			["notes", "mac-1", null],
		]);
		store.sync.graph.startTrashDays(trash.slice(0, 1).map((t) => t.id));
		store.sync.passTrashDay("2026-11-23");
		expect(store.sync.graph.trash().map((t) => t.daysLeft)).toEqual([29, null, null]);
		// A second "OK" does not start the days again.
		store.sync.graph.startTrashDays(trash.slice(0, 1).map((t) => t.id));
		expect(store.sync.graph.trash()[0]!.daysLeft).toBe(29);

		store.sync.graph.restore(trash.map((t) => t.id));
		const isBack = () => {
			expect(names().sort()).toEqual(["Idea 1", "Idea 2"]);
			expect(store.graph.readChains()).toHaveLength(1);
			expect(store.graph.readSources()).toHaveLength(1);
			expect(store.sync.graph.trash()).toEqual([]);
		};
		isBack();
		store.sync.graph.receive(all, MAC);
		isBack();
		// Also when another computer still sends the idea.
		store.sync.graph.receive(graph({ nodes: [idea(1)] }), MAC_2);
		isBack();
	});

	it("a hostile computer removes all: the ideas and notes are in the Trash until the days end", () => {
		for (const n of [1, 2, 3]) store.graph.appendNode(idea(n));
		store.sync.graph.receive(
			graph({ removed: { ids: [1, 2, 3].map((n) => idea(n).id), notes: [] } }),
			MAC,
		);
		expect(names()).toEqual([]);
		for (let i = 0; i < 40; i++) store.sync.passTrashDay(iso(NOW + i * DAY).slice(0, 10));
		expect(store.sync.graph.trash()).toHaveLength(3);
		store.sync.graph.startTrashDays(store.sync.graph.trash().map((t) => t.id));
		for (let i = 40; i < 70; i++) {
			expect(store.sync.graph.trash()).toHaveLength(3);
			store.sync.passTrashDay(iso(NOW + i * DAY).slice(0, 10));
		}
		expect(store.sync.graph.trash()).toEqual([]);
	});

	it("an idea that one computer removed does not come back from another, until the learner removes the first one", () => {
		store.sync.graph.receive(graph({ removed: { ids: [idea(1).id], notes: [] } }), MAC);
		store.sync.graph.receive(graph({ nodes: [idea(1)] }), MAC_2);
		expect(names()).toEqual([]);
		store.sync.removeComputer("mac-1");
		store.sync.graph.receive(graph({ nodes: [idea(1)] }), MAC_2);
		expect(names()).toEqual(["Idea 1"]);
	});

	it("a graph with a bad shape or over a limit changes nothing", () => {
		store.graph.appendNode(idea(1));
		const before = dump(store);
		const ids = Array.from({ length: 100_001 }, () => idea(1).id);
		for (const raw of [
			null,
			[],
			graph({ nodes: "x" }),
			graph({ removed: { ids, notes: [] } }),
			graph({ removed: { ids: ["../x"], notes: [] } }),
		])
			expect(() => store.sync.graph.receive(raw, MAC)).toThrow(sync.SyncRefusal);
		expect(dump(store)).toEqual(before);
	});

	it("a bad line does not stop the good ones", () => {
		const result = store.sync.graph.receive(
			graph({ nodes: [{ ...idea(1), id: "../x" }, idea(2)] }),
			MAC,
		);
		expect(names()).toEqual(["Idea 2"]);
		expect(result.skipped).toMatchObject([{ reason: "shape" }]);
	});

	it("knows that a sync ran, so that no code removes an argument after it", () => {
		expect(store.sync.graph.hasSynced()).toBe(false);
		store.sync.graph.receive(graph(), MAC);
		expect(store.sync.graph.hasSynced()).toBe(true);
	});

	it("saves and loads the state of each computer", () => {
		const full = state({
			triedOn: 5,
			skipped: [
				{
					kind: "nodes",
					hash: "h",
					reason: "waiting",
					needs: [{ kind: "family", id: "x" }],
					tried: "y",
				},
			],
		});
		store.sync.graph.saveState("mac-1", full);
		expect(store.sync.graph.state("mac-1")).toEqual(full);
		expect(store.sync.graph.state("mac-2")).toBeNull();
	});

	it("a false date stops the daily download after some days, until the graph of the computer changes", () => {
		const falseNote = note(1, "9999-12-31T00:00:00.000Z");
		let downloads = 0;
		const day = (n: number, theirs = "t") => {
			const now = NOW + n * DAY;
			// Two syncs on one day.
			for (const time of [now, now + 1000]) {
				const saved = store.sync.graph.state("mac-1");
				let got;
				if (sync.mustGetGraph(saved, theirs, time)) {
					downloads++;
					got = store.sync.graph.receive(graph({ notes: [falseNote] }), {
						carrier: "mac-1",
						now: time,
					});
				}
				const { lines, notes } = store.sync.graph.read();
				const mine = sync.wireGraph(lines, notes, undefined, "mac-1");
				store.sync.graph.saveState(
					"mac-1",
					sync.graphStateAfter(
						mine,
						saved,
						null,
						{ skipped: [], hash: theirs, got },
						() => undefined,
						time,
					),
				);
			}
		};
		for (let n = 0; n < 60; n++) day(n);
		expect(downloads).toBe(5);
		for (let n = 60; n < 70; n++) day(n, "changed");
		expect(downloads).toBe(10);
	});

	it("hides the ideas of a deleted lesson, and erases them only with the Trash", () => {
		const { id } = store.chats.createChat("Mine");
		store.chats.saveMessages(id, users("a"));
		const mine = idea(1, { provenance: [{ chatId: id, messageId: "a" }] });
		store.graph.appendNode(mine);
		store.graph.appendNode(idea(2, { provenance: [{ chatId: FAMILY, messageId: "" }] }));
		store.sync.graph.saveState("mac-2", state());
		expect(store.sync.graph.view()).toBeNull();
		store.chats.deleteChat(id, "delete-nodes");
		expect(store.sync.graph.view()!.nodes.map((n) => n.name)).toEqual(["Idea 2"]);
		expect(store.sync.graph.view()!.hiddenIdeas).toBe(1);
		expect(names()).toEqual(["Idea 1", "Idea 2"]);
		store.sync.families.restore(store.sync.families.trash());
		expect(store.sync.graph.view()!.nodes).toHaveLength(2);

		store.chats.deleteChat(id, "delete-nodes");
		store.sync.emptyTrash();
		expect(names()).toEqual(["Idea 2"]);
		// The next sync gets the graph of each computer again.
		expect(store.sync.graph.state("mac-2")!.theirs).toBe("");
	});

	it("an idea of a copy belongs to the family of its lesson", () => {
		const { id } = store.chats.createChat("Mine");
		store.chats.saveMessages(id, users("a", "b"));
		store.sync.families.receive(id, body([version(users("a", "c"))]), MAC);
		const copy = store.chats.listChats().find((chat) => chat.id !== id)!.id;
		store.graph.appendNode(idea(1, { provenance: [{ chatId: copy, messageId: "a" }] }));
		expect(store.sync.graph.read().lines.nodes[0]!.provenance).toEqual([
			{ chatId: id, messageId: "a" },
		]);
	});

	it.each([
		["of the learner leaves with its ideas that have no message", "mine", 0],
		["of a computer leaves, and such ideas stay hidden in the files", "theirs", 1],
	])("a lesson %s", (_name, owner, left) => {
		if (owner === "mine")
			store.chats.importChat(
				{ id: FAMILY, title: "x", createdAt: at, updatedAt: at, messages: users("a") },
				"local",
			);
		else store.sync.families.receive(FAMILY, body([version(users("a"))]), MAC);
		store.graph.appendNode(idea(1, { provenance: [{ chatId: FAMILY, messageId: "" }] }));
		const record = deleteOf(FAMILY, ["a"], { mode: "delete-nodes" });
		store.sync.families.receive(FAMILY, body([], [record]), MAC);
		expect(store.sync.graph.view()!.nodes).toEqual([]);
		store.sync.emptyTrash();
		expect(store.graph.readNodes()).toHaveLength(left);
	});

	it("calculates the view again only after a write", () => {
		store.sync.graph.receive(graph({ nodes: [idea(1)] }), MAC);
		const view = store.sync.graph.view();
		expect(store.sync.graph.view()).toBe(view);
		store.graph.appendNode(idea(2));
		expect(store.sync.graph.view()!.nodes).toHaveLength(2);
	});

	it("calculates the old hashes in parts, with a pause between them", async () => {
		for (let n = 0; n < 130; n++) store.graph.appendNode(idea(n));
		store.graph.appendChain(argument(1, [1], 2));
		store.graph.upsertSource(note(1));
		store.db.run("INSERT INTO graph_nodes (id, json) VALUES ('', 'broken')");
		const missing = () =>
			store.db.first<{ n: number }>("SELECT count(*) AS n FROM graph_nodes WHERE hash IS NULL")!.n;
		const seen: number[] = [];
		let clock = 0;
		await hashOldLines(
			store.sync.graph,
			8,
			() => ++clock,
			async () => void seen.push(missing()),
		);
		expect(seen.length).toBeGreaterThan(3);
		expect(seen.slice(0, 3)).toEqual([131, 123, 115]);
		expect(missing()).toBe(1); // the broken line
		const { lines } = store.sync.graph.read();
		const plain: GraphLines = JSON.parse(JSON.stringify(lines));
		const rows = store.db.all<{ hash: string }>(
			"SELECT hash FROM graph_nodes WHERE hash IS NOT NULL",
		);
		expect(rows.map((r) => r.hash)).toEqual(
			plain.nodes.map((line) => sync.toStoredLine("nodes", line).hash),
		);
	});
});

it("each part does at least one line, also when the read takes all of the time", () => {
	store.graph.appendNode(idea(1));
	let clock = 0;
	store.sync.graph.hashSome(8, () => (clock += 100), { table: 0, row: 0 });
	expect(store.db.first("SELECT hash FROM graph_nodes")).toEqual({ hash: expect.any(String) });
});

describe("the ledger, the folders and the last hashes", () => {
	const completed = { type: "completed" as const, lessonChatId: FAMILY, stepId: "s", at };

	it("keeps the carrier of each ledger line, and removes the lines with their computer", () => {
		store.sync.practice.appendEvents([{ ...completed, stepId: "mine" }]);
		store.sync.practice.receive([completed, { type: "false" }], MAC);
		store.sync.practice.receive([completed, { ...completed, stepId: "s2" }], MAC_2);
		expect(store.sync.practice.readEvents()).toEqual([
			{ ...completed, stepId: "mine" },
			{ ...completed, carrier: "mac-1" },
			{ ...completed, stepId: "s2", carrier: "mac-2" },
		]);
		expect(() => store.sync.practice.receive("x", MAC)).toThrow(sync.SyncRefusal);
		store.db.run("INSERT INTO practice_events (json) VALUES ('x')");
		store.sync.removeComputer("mac-1");
		expect(store.sync.practice.readEvents()).toHaveLength(2);
	});

	it("saves folders and places with their marks, and keeps a folder with a lesson", () => {
		const folder = (n: number, deleted: boolean, change: number) => ({
			id: `folder_00000000-0000-0000-0000-00000000000${n}`,
			createdAt: at,
			value: { name: `Folder ${n}`, parentId: null, deleted },
			change,
			by: "computer" as const,
		});
		const place = {
			id: note(1).id,
			value: { folderId: null, name: "Note" },
			change: 1,
			by: "computer" as const,
		};
		store.sync.organization.receive(
			{ folders: [folder(1, false, 1), folder(2, false, 1)], placements: [place] },
			MAC,
		);
		expect(store.sync.organization.read()).toEqual({
			folders: [
				{ ...folder(1, false, 1), carrier: "mac-1" },
				{ ...folder(2, false, 1), carrier: "mac-1" },
			],
			placements: [{ ...place, carrier: "mac-1" }],
		});
		store.sync.families.receive(
			FAMILY,
			body([
				version(users("a"), {
					folder: { value: folder(1, false, 1).id, change: 1, by: "computer" },
				}),
			]),
			MAC,
		);
		store.sync.organization.receive(
			{ folders: [folder(1, true, 2), folder(2, true, 2)], placements: [] },
			MAC,
		);
		expect(store.sync.organization.read().folders.map((f) => f.value.deleted)).toEqual([
			false,
			true,
		]);
		const before = dump(store);
		expect(() => store.sync.organization.receive({ folders: "x" }, MAC)).toThrow(sync.SyncRefusal);
		expect(dump(store)).toEqual(before);
	});

	it("saves the last hashes for each computer and record", () => {
		const hashes = { mine: "a", theirs: "b", triedOn: 4 };
		store.sync.saveSettled("mac-1", FAMILY, hashes);
		store.sync.saveSettled("mac-2", FAMILY, { mine: "c", theirs: "d" });
		expect(store.sync.settled("mac-1", FAMILY)).toEqual(hashes);
		expect(store.sync.settled("mac-1", "graph")).toBeNull();
		store.sync.removeComputer("mac-1");
		expect(store.sync.settled("mac-1", FAMILY)).toBeNull();
		expect(store.sync.settled("mac-2", FAMILY)).toEqual({ mine: "c", theirs: "d" });
	});

	it("removes what belongs to a computer, and no lesson, idea or note", () => {
		store.sync.families.receive(FAMILY, body([version(users("a"))]), MAC);
		store.sync.graph.receive(
			graph({ nodes: [idea(1)], notes: [note(1)], removed: { ids: [idea(2).id], notes: [] } }),
			MAC,
		);
		store.sync.graph.saveState("mac-1", state());
		store.sync.removeComputer("mac-1");
		expect(store.chats.getChat(FAMILY)).not.toBeNull();
		expect(store.graph.readNodes()).toHaveLength(1);
		expect(store.graph.readSources()).toHaveLength(1);
		expect(store.sync.graph.state("mac-1")).toBeNull();
		expect(store.db.all("SELECT * FROM removal_lists")).toEqual([]);
	});
});
