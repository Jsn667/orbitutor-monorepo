/**
 * The stores forget no field of the sync records (ADR 0005, slice S3). `Every`
 * makes each field necessary. Thus a new field in `packages/core/src/sync/`
 * stops the type check here, until this file has it. Then the test shows
 * whether the store keeps it.
 */
import type { ExtractionRunUsage, NotesSource } from "@/lib/shared";
import type {
	Carried,
	DeleteRecord,
	GraphLines,
	GraphSyncState,
	OtherText,
	SettledHashes,
	SyncFamily,
	SyncFolder,
	SyncPlacement,
	SyncVersion,
	TrashedVersion,
} from "@orbitutor/core/sync/index";
import { createGraphRows, LINE_KINDS } from "@/store/graph-rows";

import { makeTestStore } from "../helpers/local-store";
import {
	body,
	DAY,
	deleteOf,
	FAMILY,
	familyOf,
	iso,
	MAC,
	MAC_2,
	NOW,
	OTHER,
	user,
	users,
	version,
	type TestStore,
} from "../helpers/sync-records";

/** Each field at each depth is necessary. */
type Every<T> = T extends readonly (infer U)[]
	? Every<U>[]
	: T extends object
		? { [K in keyof T]-?: Every<T[K]> }
		: T;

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
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const MARK = { carrier: "mac-1", relayed: true as const };
const CALL = {
	inputTokens: 1,
	outputTokens: 2,
	cacheReadTokens: 3,
	cacheWriteTokens: 4,
	cacheWrite1hTokens: 5,
	reasoningTokens: 6,
};
const EXTRACTION: Every<ExtractionRunUsage> = {
	startedAt: 1,
	at: iso(NOW),
	durationMs: 2,
	stats: { nodes: 1, chains: 2 } as never,
	stages: {
		extractor: { model: "m", steps: [CALL] },
		auditor: { model: "m", steps: [CALL] },
	},
};
const SIDE_MESSAGE = {
	id: "q1",
	role: "assistant" as const,
	text: "text",
	quotes: ["quote"],
	quoteCitations: ["link"],
	at: iso(NOW),
	model: "m",
	requestId: "r",
	stopped: true,
	pending: true,
	// The store changes other words to a text of the app.
	error: "The reply did not arrive. Try again.",
};
const versionWith = (
	...ids: string[]
): Every<Omit<SyncVersion, "messages" | "tree">> & Pick<SyncVersion, "messages" | "tree"> => ({
	...MARK,
	createdAt: iso(NOW - DAY),
	updatedAt: iso(NOW),
	kind: "practice",
	practiceSource: { lessonChatId: OTHER, stepIds: ["x"] } as never,
	tree: { nodes: [{ id: "n", title: "T" }], edges: [{ from: "n", to: "n" }], version: 3 } as never,
	messages: users(...ids),
	name: { value: "Name", change: 7, by: "computer" },
	folder: { value: "folder_1", change: 8, by: "phone" },
	turns: [{ id: "t1", messageId: ids[0]!, at: iso(NOW), model: "m", steps: [CALL], ...MARK }],
	extractions: [{ ...EXTRACTION, ...MARK }],
	sideChats: [
		{
			id: "s1",
			anchor: { messageId: ids[0]!, partId: "p", blockIndex: 0, blockText: "b" },
			open: true,
			createdAt: iso(NOW),
			messages: [{ ...SIDE_MESSAGE, ...MARK }],
			contextSnapshot: [SIDE_MESSAGE],
			...MARK,
		},
	],
	imageSnapshots: {
		["a".repeat(64)]: { mimeType: "image/png", data: "", width: 2, height: 3, ...MARK },
	},
});

describe("a round trip keeps each field", () => {
	it("of a family", () => {
		const trashed: Every<Pick<TrashedVersion, "daysLeft">> & TrashedVersion = {
			version: versionWith("a", "d"),
			daysLeft: 12,
		};
		const record: Every<DeleteRecord> = {
			...MARK,
			id: "del_1",
			family: FAMILY,
			messageIds: ["a", "d"],
			mode: "delete-nodes",
			cancelled: true,
			heldIds: ["a"],
			applied: true,
			keepsRest: true,
		};
		const other: Required<OtherText> = { carrier: "mac-2", message: user("a", { content: "o" }) };
		const family: Required<SyncFamily> = {
			id: FAMILY,
			versions: [versionWith("a", "b"), versionWith("a", "c")],
			trash: [trashed, { ...trashed, version: versionWith("a", "e"), daysLeft: null }],
			deletes: [record],
			otherTexts: [other],
		};
		store.sync.families.receive(FAMILY, body([version(users("a"))]), MAC);
		store.sync.families.change(FAMILY, () => family);
		expect(plain(familyOf(store))).toEqual(plain(family));
	});

	it("of the graph", () => {
		const mark = { ...MARK, sendBack: true as const };
		const point = { chatId: FAMILY, messageId: "a" };
		const lines: Every<GraphLines> = {
			nodes: [
				{
					id: "n_1",
					name: "N",
					statement: "S",
					aliases: ["x"],
					createdAt: iso(NOW),
					provenance: [point],
					...mark,
				},
			],
			chains: [
				{
					id: "arg_1",
					premises: ["n_1"],
					conclusion: "n_2",
					createdAt: iso(NOW),
					provenance: [point],
					...mark,
				},
			],
			coverage: [{ chatId: FAMILY, fp: "f", tokens: 1, foldedAt: iso(NOW), ...mark }],
			checkpoints: [{ chatId: FAMILY, foldedAt: iso(NOW), ...mark }],
		};
		const note: Every<Carried<NotesSource>> = {
			id: "src_1",
			filePath: "/a/b.md",
			importedAt: iso(NOW),
			contentFp: "c",
			extractions: [EXTRACTION],
			...mark,
		};
		const rows = createGraphRows(store.db);
		for (const kind of LINE_KINDS) rows.save(kind, lines[kind]);
		rows.saveNotes([note]);
		expect(plain(store.sync.graph.read())).toEqual(plain({ lines, notes: [note] }));
	});

	it("of the folders, the state of a graph and the last hashes", () => {
		const folder: Every<SyncFolder> = {
			...MARK,
			id: "f",
			createdAt: iso(NOW),
			importPath: "/a",
			value: { name: "F", parentId: "g", deleted: true } as never,
			change: 1,
			by: "phone",
		};
		const place: Every<SyncPlacement> = {
			...MARK,
			id: "src_1",
			value: { folderId: "f", name: "N" } as never,
			change: 2,
			by: "computer",
		};
		store.sync.organization.save({ folders: [folder], placements: [place] });
		expect(store.sync.organization.read()).toEqual({ folders: [folder], placements: [place] });

		const state: Required<GraphSyncState> = {
			mine: "m",
			theirs: "t",
			triedOn: 3,
			skipped: [{ kind: "nodes", hash: "h", reason: "waiting", needs: [], tried: "y" }],
		};
		store.sync.graph.saveState("mac-1", state);
		expect(store.sync.graph.state("mac-1")).toEqual(state);
		const hashes: Required<SettledHashes> = { mine: "m", theirs: "t", triedOn: 3 };
		store.sync.saveSettled("mac-1", "r", hashes);
		expect(store.sync.settled("mac-1", "r")).toEqual(hashes);
	});
});

describe("what a save must not forget", () => {
	it("the plan of a lesson stays after a sync", () => {
		const id = lesson("a");
		const tree = { nodes: [], edges: [], version: 1 };
		store.chats.saveTree(id, tree);
		store.sync.families.receive(id, body([version(users("a", "b"))]), MAC);
		expect(store.chats.getChat(id)!.tree).toEqual(tree);
	});

	it("the unknown fields of a lesson come back from the Trash", () => {
		const id = lesson("a");
		store.db.run("UPDATE chats SET extra_json = ? WHERE id = ?", '{"futureField":1}', id);
		store.chats.deleteChat(id);
		store.sync.families.restore(store.sync.families.trash());
		expect(store.chats.getChat(id)).toMatchObject({ futureField: 1 });
	});

	it("the error of a side chat has no words of a provider", () => {
		const id = lesson("a");
		store.chats.updateSideChats(id, () => [
			{
				id: "t",
				anchor: { messageId: "a", partId: "a-t0", blockIndex: 0, blockText: "b" },
				open: true,
				createdAt: "x",
				messages: [
					{ id: "q", role: "assistant", text: "", at: "x", error: "RAW sk-secret provider words" },
				],
			},
		]);
		expect(store.chats.getChat(id)!.sideChats![0]!.messages[0]!.error).toBeTruthy();
		expect(JSON.stringify(store.db.all("SELECT * FROM chats"))).not.toContain("sk-secret");
	});
});

describe("the limits of a family", () => {
	it("count the delete records and the other texts", () => {
		store.close();
		store = makeTestStore(undefined, { familyBytes: 3000 });
		const id = lesson("a");
		const ids = Array.from({ length: 300 }, (_, i) => `message${i}`);
		store.sync.families.receive(id, body([], [deleteOf(id, ids, { id: "d1" })]), MAC);
		expect(store.sync.families.receive(id, body([version(users("a", "b"))]), MAC)).toMatchObject({
			tooLarge: true,
		});
	});

	it("are one limit for the delete records of all unknown lessons", () => {
		let full = 0;
		for (let f = 0; f < 22; f++) {
			const id = `chat_strange0_${String(f).padStart(8, "0")}`;
			const records = Array.from({ length: 1000 }, (_, i) => deleteOf(id, [`m${i}`]));
			const result = store.sync.families.receive(id, body([], records), MAC);
			if (result.ok) full += result.merged.full;
		}
		expect(full).toBeGreaterThan(0);
	});
});

describe("a note that a computer removed", () => {
	const note = (at: number) => ({ id: "src_000000000001", importedAt: iso(at) });
	const graph = (extra: object) => ({
		nodes: [],
		chains: [],
		coverage: [],
		checkpoints: [],
		notes: [],
		removed: { ids: [], notes: [] },
		...extra,
	});
	const removed = (at: number) => graph({ removed: { ids: [], notes: [note(at)] } });

	it("stays after a restore, also when two computers removed it at different times", () => {
		store.graph.upsertSource({ ...note(NOW - 3 * DAY), filePath: "n.md" });
		store.sync.graph.receive(removed(NOW - 3 * DAY), MAC);
		store.sync.graph.receive(removed(NOW - DAY), MAC_2);
		store.sync.graph.restore(store.sync.graph.trash().map(({ id }) => id));
		store.sync.graph.receive(removed(NOW - DAY), MAC_2);
		expect(store.graph.readSources()).toHaveLength(1);
	});

	it("does not come back from another computer", () => {
		store.sync.graph.receive(removed(NOW - DAY), MAC);
		store.sync.graph.receive(graph({ notes: [{ ...note(NOW - DAY), filePath: "n.md" }] }), MAC_2);
		expect(store.graph.readSources()).toEqual([]);
	});
});
