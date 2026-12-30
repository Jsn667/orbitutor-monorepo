/**
 * The graph files, the folders and the marks after the first sync (ADR 0005,
 * sections 6 and 9), with real files. Before the first sync, no byte changes.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { GraphChain, GraphNode } from "@orbitutor/core";
import { emptyOrganization, fromStoredLine, toStoredLine, type SyncOrganization } from "@orbitutor/core/sync/index";
import { goldenLines, iso, NOW } from "./helpers/sync-records.ts";
import { stopAfter } from "./helpers/sync-disk.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-graph-store-"));
process.env.LH_DATA_DIR = root;
const { LEDGER_FILES, SOURCE_ORGANIZATION_FILE } = await import("#server/config.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { prepareOrganization, sourceOrganizationStore, writeLessonFolders } = await import("../src/store/source-organization.ts");
const { syncStore } = await import("../src/store/sync-store.ts");
const { shownGraphStore, keepsRedundantChains } = await import("../src/server/shown-graph.ts");

beforeEach(() => { for (const name of fs.readdirSync(root)) fs.rmSync(path.join(root, name), { recursive: true, force: true }); });
after(() => fs.rmSync(root, { recursive: true, force: true }));

const point = { chatId: "c", messageId: "m" };
const node = (id: string, extra: object = {}): GraphNode => ({ id, name: id, statement: `${id} statement`, aliases: [], createdAt: iso(NOW), provenance: [point], ...extra });
const chain = (id: string, premises: string[], conclusion: string): GraphChain => ({ id, premises, conclusion, createdAt: iso(NOW), provenance: [point] });
const rawLines = (file: string) => fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);

describe("the graph files", () => {
	const golden = () => {
		fs.mkdirSync(path.dirname(LEDGER_FILES.nodes), { recursive: true });
		for (const line of goldenLines<GraphNode>("nodes")) fs.appendFileSync(LEDGER_FILES.nodes, `${JSON.stringify(line)}\n`);
		for (const line of goldenLines<GraphChain>("chains")) fs.appendFileSync(LEDGER_FILES.chains, `${JSON.stringify(line)}\n`);
	};
	it("no line has a hash before the first sync, and a read changes no byte", () => {
		golden();
		const before = fs.readFileSync(LEDGER_FILES.nodes);
		assert.equal(syncStore.isGraphSynced(), false);
		assert.deepEqual(syncStore.readGraphLines().nodes, goldenLines("nodes"));
		assert.deepEqual(fs.readFileSync(LEDGER_FILES.nodes), before);
		graphStore.appendNode(node("n_new"));
		assert.ok(rawLines(LEDGER_FILES.nodes).every((line) => !("hash" in line)));
	});
	it("after the first sync each line has its hash and its mark, and the readers do not see the hash", () => {
		golden();
		syncStore.startGraphSync();
		graphStore.appendNode({ ...node("n_new"), carrier: "p", relayed: true } as GraphNode);
		const raw = rawLines(LEDGER_FILES.nodes);
		for (const line of raw) {
			const { hash, ...plain } = line;
			assert.equal(hash, (toStoredLine("nodes", plain as never) as { hash?: string }).hash);
			assert.deepEqual(fromStoredLine("nodes", line as never), plain);
		}
		const last = graphStore.readNodes().at(-1)! as GraphNode & { carrier?: string; hash?: string };
		assert.deepEqual([last.carrier, "hash" in last], ["p", false]);
		assert.equal(raw.length, goldenLines("nodes").length + 1);
	});
	it("a line that the app changes gets a new hash", () => {
		graphStore.appendNode(node("n_1"));
		syncStore.startGraphSync();
		const [before] = rawLines(LEDGER_FILES.nodes);
		graphStore.rewriteLedgers({ nodes: graphStore.readNodes().map((line) => ({ ...line, aliases: ["more"] })) });
		assert.notEqual(rawLines(LEDGER_FILES.nodes)[0]!.hash, before!.hash);
	});
	it("a stop in the first sync loses no line, and the next rewrite adds the missing hashes", () => {
		for (let stops = 0, done = false; !done; stops++) {
			fs.rmSync(path.join(root, "graph"), { recursive: true, force: true });
			golden();
			done = stopAfter(stops, () => syncStore.startGraphSync(), true);
			assert.deepEqual(graphStore.readNodes(), goldenLines("nodes"));
			syncStore.startGraphSync();
			graphStore.rewriteLedgers({ nodes: graphStore.readNodes() });
			assert.ok(rawLines(LEDGER_FILES.nodes).every((line) => typeof line.hash === "string"));
			assert.deepEqual(graphStore.readChains(), goldenLines("chains"));
		}
	});
	it("a redundant argument stays in the file after the first sync, and the learner does not see it", () => {
		for (const id of ["a", "b", "c"]) graphStore.appendNode(node(id));
		syncStore.startGraphSync();
		assert.equal(keepsRedundantChains(), true);
		for (const line of [chain("arg_1", ["a", "b"], "c"), chain("arg_2", ["b"], "c")]) graphStore.appendChain(line);
		assert.deepEqual([graphStore.readChains().length, shownGraphStore.readChains().map((line) => line.id)], [2, ["arg_2"]]);
	});
	it("the view is calculated one time until a file changes", () => {
		graphStore.appendNode(node("a"));
		syncStore.startGraphSync();
		const [first] = shownGraphStore.readNodes();
		assert.equal(shownGraphStore.readNodes()[0], first);
		graphStore.appendNode(node("b"));
		assert.equal(shownGraphStore.readNodes().length, 2);
	});
	it("saves the notes with their marks", () => {
		const note = { id: "src_1", filePath: "a.md", importedAt: iso(NOW), carrier: "p" };
		graphStore.upsertSource({ id: "src_0", filePath: "b.md", importedAt: iso(NOW) });
		graphStore.upsertSource(note);
		assert.deepEqual(graphStore.readSources().map(({ id, ...rest }) => [id, (rest as { carrier?: string }).carrier]), [["src_0", undefined], ["src_1", "p"]]);
	});
});

describe("the folders", () => {
	const folder = (id: string, name: string, parentId: string | null = null) => ({ id, name, parentId, createdAt: iso(NOW) });
	const phone = (organization: Partial<SyncOrganization>) => {
		const folder = fs.mkdtempSync(path.join(root, "ready-"));
		const prepared = prepareOrganization({ ...emptyOrganization(), ...organization }, { carrier: "p", now: Date.now() }, folder);
		assert.equal(syncStore.commitOrganization(prepared.write), true);
	};
	const change = Date.now() - 1000;

	it("a file of an older app opens, and the screens never see the sync fields", () => {
		const old = { version: 1 as const, folders: [folder("f", "F"), folder("g", "G", "f")], placements: { src_1: { folderId: "g", name: "Notes" }, chat_1: { folderId: "f" }, book: { folderId: "f", name: "Book" } } };
		fs.mkdirSync(path.dirname(SOURCE_ORGANIZATION_FILE), { recursive: true });
		fs.writeFileSync(SOURCE_ORGANIZATION_FILE, JSON.stringify(old));
		assert.deepEqual(sourceOrganizationStore.read(), old);
		const { folders, placements } = syncStore.readSyncedOrganization();
		assert.deepEqual([folders.map((f) => [f.id, f.change]), placements.map((p) => p.id)], [[["f", 0], ["g", 0]], ["src_1", "book"]]);
		sourceOrganizationStore.write(old);
		assert.deepEqual(sourceOrganizationStore.read(), old);
	});
	it("a change by the learner gets a number and ends the mark, and the other records keep theirs", () => {
		phone({ folders: [{ id: "f", createdAt: iso(NOW), value: { name: "F", parentId: null, deleted: false }, change, by: "phone" }, { id: "g", createdAt: iso(NOW), value: { name: "G", parentId: null, deleted: false }, change, by: "phone" }], placements: [{ id: "src_1", value: { folderId: "f" }, change, by: "phone" }] });
		const before = sourceOrganizationStore.read();
		sourceOrganizationStore.write({ ...before, folders: before.folders.map((f) => (f.id === "f" ? { ...f, name: "New" } : f)), placements: { src_1: { folderId: "g" } } });
		const { folders, placements } = syncStore.readSyncedOrganization();
		const [f, g] = folders;
		assert.deepEqual([f!.value.name, f!.by, f!.carrier, f!.change > change], ["New", "computer", undefined, true]);
		assert.deepEqual([g!.by, g!.carrier, g!.change], ["phone", "p", change]);
		assert.deepEqual([placements[0]!.value.folderId, placements[0]!.carrier, placements[0]!.by], ["g", undefined, "computer"]);
	});
	it("a deleted folder keeps its id and its number, and comes back only when a lesson needs it", () => {
		sourceOrganizationStore.write({ version: 1, folders: [folder("f", "F")], placements: {} });
		sourceOrganizationStore.write({ version: 1, folders: [], placements: {} });
		assert.deepEqual([sourceOrganizationStore.read().folders, syncStore.readSyncedOrganization().folders.map((f) => f.value.deleted)], [[], [true]]);
		phone({});
		assert.deepEqual(sourceOrganizationStore.read().folders, []);
		writeLessonFolders(new Map([["chat_1", { value: "f", change: 1, by: "computer" }]]), Date.now());
		assert.deepEqual(sourceOrganizationStore.read().folders.map((f) => f.name), ["F"]);
	});
	it("a change by an older app wins over the saved number", () => {
		phone({ folders: [{ id: "f", createdAt: iso(NOW), value: { name: "F", parentId: null, deleted: false }, change, by: "phone" }] });
		const raw = JSON.parse(fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8")) as { folders: { name: string }[] };
		raw.folders[0]!.name = "Old app";
		fs.writeFileSync(SOURCE_ORGANIZATION_FILE, JSON.stringify(raw));
		const [f] = syncStore.readSyncedOrganization().folders;
		assert.deepEqual([f!.value.name, f!.change, f!.by, f!.carrier], ["Old app", change + 1, "computer", undefined]);
	});
});
