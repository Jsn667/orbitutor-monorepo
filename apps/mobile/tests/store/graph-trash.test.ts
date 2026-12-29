/** The ideas and notes that a computer removed: the limit, and a restore that stays (ADR 0005, slice S3). */
import type { GraphNode } from "@/lib/shared";
import { GraphTrashFullError } from "@/store/graph-sync";

import { makeTestStore } from "../helpers/local-store";
import { DAY, dump, FAMILY, iso, MAC, MAC_2, NOW, type TestStore } from "../helpers/sync-records";

const idea = (n: number): GraphNode => ({
	id: `n_${String(n).padStart(12, "0")}`,
	name: `Idea ${n}`,
	statement: "S",
	aliases: [],
	createdAt: iso(NOW - DAY),
	provenance: [{ chatId: FAMILY, messageId: "a" }],
});
const argument = {
	id: "arg_000000000001",
	premises: [idea(1).id, idea(2).id],
	conclusion: idea(3).id,
	createdAt: iso(NOW - DAY),
	provenance: [{ chatId: FAMILY, messageId: "a" }],
};
const graph = (extra: object = {}) => ({
	nodes: [],
	chains: [],
	coverage: [],
	checkpoints: [],
	notes: [],
	removed: { ids: [], notes: [] },
	...extra,
});
const removal = (...ids: string[]) => graph({ removed: { ids, notes: [] } });

let store: TestStore;
beforeEach(() => {
	store = makeTestStore();
});
afterEach(() => store.close());
const names = () => store.graph.readNodes().map((n) => n.name);
const restoreAll = () => store.sync.graph.restore(store.sync.graph.trash().map(({ id }) => id));

describe("a restored line stays", () => {
	it("after a new pairing with the computer", () => {
		store.graph.appendNode(idea(1));
		store.sync.graph.receive(removal(idea(1).id), MAC);
		store.sync.removeComputer("mac-1");
		restoreAll();
		store.sync.graph.receive(removal(idea(1).id), { ...MAC, carrier: "mac-new" });
		expect(names()).toEqual(["Idea 1"]);
		expect(store.sync.graph.trash()).toEqual([]);
	});

	it("when the computer sends the removal again after an empty list", () => {
		for (const n of [1, 2, 3]) store.graph.appendNode(idea(n));
		store.graph.appendChain(argument);
		store.sync.graph.receive(removal(argument.id), MAC);
		store.sync.graph.receive(graph(), MAC);
		restoreAll();
		store.sync.graph.receive(removal(argument.id), MAC);
		expect(store.graph.readChains()).toHaveLength(1);
		expect(store.sync.graph.trash()).toEqual([]);
	});

	it("but a restored argument does not keep an idea that no computer removed", () => {
		for (const n of [1, 2, 3]) store.graph.appendNode(idea(n));
		store.graph.appendChain(argument);
		store.sync.graph.receive(removal(argument.id), MAC);
		restoreAll();
		// The learner did not restore the idea, so a later removal gives a notice.
		store.sync.graph.receive(removal(idea(1).id), MAC);
		expect(store.sync.graph.trash().some(({ kind }) => kind === "nodes")).toBe(true);
	});
});

describe("the limit of the lines that one computer can put in the Trash", () => {
	const fill = (limits: { lines?: number; chars?: number }) => {
		store.close();
		store = makeTestStore(undefined, { graphTrash: { lines: 1e9, chars: 1e9, ...limits } });
		for (const n of [1, 2, 3, 4]) store.graph.appendNode(idea(n));
	};
	const receive = (raw: unknown, arrival = MAC) => store.sync.graph.receive(raw, arrival);
	const size = () => JSON.stringify(idea(1)).length;

	it.each([
		["lines", () => ({ lines: 2 })],
		["size", () => ({ chars: 2 * size() + 10 })],
	])("refuses the complete graph over the limit of the %s, and erases nothing", (_name, limits) => {
		fill(limits());
		receive(removal(idea(1).id, idea(2).id));
		const before = dump(store);
		let error: unknown;
		try {
			receive(removal(idea(1).id, idea(2).id, idea(3).id));
		} catch (e) {
			error = e;
		}
		expect(error).toBeInstanceOf(GraphTrashFullError);
		expect(error).toMatchObject({ code: "graph-trash-full", computer: "mac-1" });
		expect(dump(store)).toEqual(before);
		// A graph that removes nothing more still arrives.
		receive({ ...removal(idea(1).id, idea(2).id), nodes: [idea(9)] });
		expect(names()).toEqual(["Idea 3", "Idea 4", "Idea 9"]);
		// Another computer has its own place.
		receive(removal(idea(3).id), MAC_2);
		expect(names()).toEqual(["Idea 4", "Idea 9"]);
		// The learner makes space.
		store.sync.emptyTrash();
		receive(removal(idea(4).id));
		expect(names()).toEqual(["Idea 9"]);
	});

	it("accepts one removal over the limit when nothing of the computer waits", () => {
		fill({ lines: 2, chars: 10 });
		// The lines of another computer do not count.
		receive(removal(idea(4).id), MAC_2);
		receive(removal(idea(1).id, idea(2).id, idea(3).id));
		expect(names()).toEqual([]);
		expect(store.sync.graph.trash()).toHaveLength(4);
		store.graph.appendNode(idea(5));
		expect(() => receive(removal(idea(5).id))).toThrow(GraphTrashFullError);
		expect(names()).toEqual(["Idea 5"]);
	});

	it("has the limit of one graph when no test changes it", () => {
		const add = store.db;
		add.run(
			`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100000)
			 INSERT INTO graph_trash (computer_id, kind, json) SELECT 'mac-1', 'nodes', '{}' FROM n`,
		);
		store.graph.appendNode(idea(1));
		expect(() => receive(removal(idea(1).id))).toThrow(GraphTrashFullError);
		expect(names()).toEqual(["Idea 1"]);
		add.run("DELETE FROM graph_trash WHERE seq = 1");
		receive(removal(idea(1).id));
		expect(names()).toEqual([]);
	});
});
