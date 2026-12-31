/** The graph, the folders and the practice ledger in the sync service (ADR 0005, S4): the real routes, the real worker and real files. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { CoverageEntry, GraphChain, GraphNode, NotesSource } from "@orbitutor/core/contracts";
import { coverageSlots } from "@orbitutor/core/coverage";
import type { LhMessage } from "@orbitutor/core/native-messages";
import type { PracticeEvent } from "@orbitutor/core/practice-ledger";
import { graphHash, ledgerHash, newFamily, organizationHash, parseLedger, parseOrganization, parseSkipped, receiveGraph, toStoredLine, trashKey, type SkippedLine, type SyncVersion, type WireGraph } from "@orbitutor/core/sync/index";
import { DAY_MS, iso, reply, user, version } from "./helpers/sync-records.ts";
import { stopAfter } from "./helpers/sync-disk.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-shared-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
const { body, diskOf, getShared, L, manifest, OTHER_PHONE, P, PHONE, post, postShared, record, teach, wipe } = await import("./helpers/sync-service.ts");
const { LEDGER_FILES, SOURCE_ORGANIZATION_FILE, SOURCES_FILE } = await import("#server/config.ts");
const { stores } = await import("../src/server/stores.ts");
const { deleteFromGraph, moveChatsToTrash } = await import("../src/server/trash.ts");
const { shownGraphStore } = await import("../src/server/shown-graph.ts");
const { endWork } = await import("../src/server/sync/run-work.ts");
const { WORK } = await import("../src/server/sync/work.ts");
const { shortSkipped } = await import("../src/server/sync/work-shared.ts");
const { SERVICE_LIMITS } = await import("../src/server/sync/limits.ts");
const { readyFolder } = await import("../src/store/sync-commit.ts");
const { receivedTotals, STORE_LIMITS } = await import("../src/store/sync-received.ts");
const { PRACTICE_LEDGER_FILE } = await import("../src/store/practice-reviews.ts");
const { writeLessonFolders } = await import("../src/store/source-organization.ts");
const { chatStore, graphStore, syncStore, practiceReviewStore, sourceOrganizationStore } = stores;

beforeEach(() => wipe(root));
after(() => {
	endWork();
	fs.rmSync(root, { recursive: true, force: true });
});

const T = iso(Date.now() - DAY_MS);
const NOTE = "src_0123456789ab";
const idea = (n: number, evidence: [string, string][] = [[NOTE, ""]], extra: Partial<GraphNode> = {}): GraphNode => ({ id: `n_${String(n).padStart(12, "0")}`, name: `Idea ${n}`, statement: `Statement ${n}.`, aliases: [], createdAt: T, provenance: evidence.map(([chatId, messageId]) => ({ chatId, messageId })), ...extra });
const argument = (n: number, premises: number[], conclusion: number, evidence: [string, string][] = [[NOTE, ""]]): GraphChain => ({ id: `arg_${String(n).padStart(12, "0")}`, premises: premises.map((id) => idea(id).id), conclusion: idea(conclusion).id, createdAt: T, provenance: evidence.map(([chatId, messageId]) => ({ chatId, messageId })) });
const note = (id = NOTE, filePath = "Biology.md"): Pick<NotesSource, "id" | "filePath" | "importedAt"> => ({ id, filePath, importedAt: T });
const graph = (lines: Partial<WireGraph>): object => ({ nodes: [], chains: [], coverage: [], checkpoints: [], notes: [], ...lines });
const good = () => graph({ notes: [note()], nodes: [idea(1), idea(2), idea(3)], chains: [argument(1, [1, 2], 3)] });
const save = (id: string, ...versions: SyncVersion[]) => syncStore.updateFamily(id, () => newFamily(id, versions));
/** Without the places of the ideas on the map: they come a moment after the answer. */
const filesNow = () => { const { "graph/positions.json": _places, ...files } = diskOf(root); return files; };
const markIn = (line: object | undefined) => (line as { carrier?: string } | undefined)?.carrier;
const onDisk = () => { const { nodes, chains, coverage, checkpoints } = syncStore.readGraphLines(); return { nodes, chains, coverage, checkpoints, notes: graphStore.readSources() }; };
const quiet = async <V>(work: () => Promise<V>): Promise<V> => {
	const { error } = console;
	console.error = () => undefined;
	try { return await work(); } finally { console.error = error; }
};
const extracting = async (work: () => Promise<void>) => {
	const runs = ((globalThis as Record<string, unknown>).__lhExtractionRuns ??= { running: new Map() }) as { running: Map<string, object> };
	runs.running.set("x", { chatId: L, startedAt: Date.now() });
	try { await work(); } finally { runs.running.delete("x"); }
};

describe("the graph of a phone", () => {
	it("comes in with the mark of the phone, and the answer has the hash of the disk", async () => {
		graphStore.upsertSource({ id: "src_aaaaaaaaaaaa", filePath: "/Users/me/Own.md", importedAt: T });
		graphStore.appendNode(idea(9, [["src_aaaaaaaaaaaa", ""]]));
		const answer = await postShared("graph", good());
		assert.equal(answer.status, 200, JSON.stringify(answer.json));
		assert.deepEqual([answer.json.skipped, answer.json.full, answer.json.early, answer.json.cut], [[], 0, false, 0]);
		const { nodes, chains, notes } = onDisk();
		assert.deepEqual(nodes.map((line) => [line.name, markIn(line)]), [["Idea 9", undefined], ["Idea 1", PHONE], ["Idea 2", PHONE], ["Idea 3", PHONE]]);
		assert.deepEqual([chains.map(markIn), notes.map((line) => [line.filePath, markIn(line)])], [[PHONE], [["/Users/me/Own.md", undefined], ["Biology.md", PHONE]]]);
		const sent = await getShared("graph");
		assert.equal(answer.json.hash, graphHash(sent.json as WireGraph));
		assert.deepEqual((await manifest()).json.graph, { state: "ok", hash: answer.json.hash });
		assert.equal(shownGraphStore.readNodes().length, 4, "the learner sees the ideas");
	});
	it("the same request again changes no file and gives the same answer", async () => {
		const first = await postShared("graph", good());
		const disk = filesNow();
		const totals = receivedTotals();
		assert.ok(totals.totalBytes > 0, "the lines count for the limits");
		const second = await postShared("graph", good());
		assert.deepEqual([second.json, filesNow(), receivedTotals()], [first.json, disk, totals]);
	});
	it("an idea with no evidence waits, and the others come in", async () => {
		save(L, version([user("a"), reply("b")]));
		const answer = await postShared("graph", graph({ nodes: [idea(1, [[L, "b"]]), idea(2, [[P, "z"]]), idea(3, [[L, "unknown"]]), { ...idea(4), name: 7 } as never], chains: [argument(1, [1], 2, [[L, "b"]])] }));
		assert.deepEqual(onDisk().nodes.map((line) => line.name), ["Idea 1"]);
		const skipped = parseSkipped(answer.json.skipped) as SkippedLine[];
		assert.deepEqual(skipped.map(({ kind, reason, needs }) => [kind, reason, needs?.[0]]), [
			["nodes", "shape", undefined],
			["nodes", "waiting", { kind: "family", id: P }],
			["nodes", "waiting", { kind: "message", family: L, id: "unknown" }],
			["chains", "waiting", { kind: "idea", id: idea(2).id }],
		]);
	});
	it("a lesson in the Trash and a delete record are evidence too", async () => {
		save(L, version([user("a"), user("b")]));
		moveChatsToTrash([L], "preserve-graph");
		await post(P, body(null, [record("d1", ["z"], "preserve-graph", P)]));
		const answer = await postShared("graph", graph({ nodes: [idea(1, [[L, "b"]]), idea(2, [[P, "z"]])] }));
		assert.deepEqual([answer.json.skipped, onDisk().nodes.length], [[], 2]);
	});
	it("cannot say that a message of the computer is done, but its own message can be done", async () => {
		const mine = reply("b");
		const theirs = { ...reply("c", [{ type: "text", text: "from the phone" }]), madeOn: "phone" } as LhMessage;
		save(L, version([user("a"), mine, theirs]));
		const fp = (message: LhMessage) => coverageSlots([message])[0]!.fp;
		const line = (message: LhMessage): CoverageEntry => ({ chatId: L, fp: fp(message), tokens: 1, foldedAt: T });
		const answer = await postShared("graph", graph({ coverage: [line(mine), line(theirs)] }));
		assert.deepEqual([onDisk().coverage.map((entry) => entry.fp), answer.json.skipped.length], [[fp(theirs)], 1]);
	});
	it("adds no words with no evidence to an idea of the computer", async () => {
		graphStore.appendNode(idea(1, [["c", "m"]]));
		const answer = await postShared("graph", graph({ nodes: [idea(1, [], { aliases: ["False words"] })] }));
		assert.deepEqual([answer.json.skipped[0].reason, onDisk().nodes.length], ["evidence", 1]);
	});
	it("a removal list of a phone removes nothing", async () => {
		await postShared("graph", good());
		const before = onDisk();
		const answer = await postShared("graph", { ...good(), removed: { ids: [idea(1).id], notes: [{ id: NOTE, importedAt: T }] } });
		assert.equal(answer.status, 200);
		assert.deepEqual([onDisk(), syncStore.readRemoved()], [before, { ids: [], notes: [] }]);
	});
	it("a false short argument hides a longer one and never erases it", async () => {
		for (const n of [1, 2, 3]) graphStore.appendNode(idea(n, [["c", "m"]]));
		graphStore.appendChain(argument(1, [1, 2], 3, [["c", "m"]]));
		await postShared("graph", graph({ notes: [note()], chains: [argument(2, [2], 3)] }));
		assert.deepEqual(onDisk().chains.map((line) => line.id), [argument(1, [1], 2).id, argument(2, [1], 2).id]);
		assert.deepEqual(shownGraphStore.readChains().map((line) => line.id), [argument(2, [1], 2).id]);
		deleteFromGraph((store) => store.rewriteLedgers({ chains: store.readChains().filter((line) => line.id !== argument(2, [1], 2).id) }));
		assert.deepEqual(shownGraphStore.readChains().map((line) => line.id), [argument(1, [1], 2).id], "the real one shows again");
	});
	it("an idea that the learner deleted does not come back, and the phone gets the list", async () => {
		await postShared("graph", good());
		deleteFromGraph((store) => store.rewriteLedgers({ nodes: store.readNodes().filter((line) => line.id !== idea(1).id), chains: [] }));
		const answer = await postShared("graph", good());
		assert.deepEqual(answer.json.skipped.map((line: SkippedLine) => [line.kind, line.reason]), [["nodes", "removed"], ["chains", "removed"]]);
		assert.deepEqual([onDisk().nodes.length, onDisk().chains.length], [2, 0]);
		assert.ok((await getShared("graph")).json.removed.ids.includes(idea(1).id));
	});
	it("the new ideas get a place on the map, and the old places stay near", async () => {
		await postShared("graph", good());
		for (let i = 0; i < 500 && Object.keys(graphStore.readPositions()).length < 3; i++) await new Promise((resolve) => setTimeout(resolve, 20));
		const places = graphStore.readPositions();
		for (const n of [1, 2, 3]) assert.ok(places[idea(n).id], `idea ${n}`);
	});
	it("the next request does not wait for the places, and ideas that come during this work get a place too", async () => {
		const many = Array.from({ length: 1_000 }, (_, n) => idea(100 + n));
		const isPlaced = (n: number) => graphStore.readPositions()[idea(n).id] !== undefined;
		await postShared("graph", graph({ notes: [note()], nodes: many }));
		assert.equal((await postShared("graph", graph({ notes: [note()], nodes: [idea(1)] }))).status, 200);
		assert.equal(isPlaced(100), false, "the answer came before the places");
		for (let i = 0; i < 1_000 && !(isPlaced(1) && isPlaced(1_099)); i++) await new Promise((resolve) => setTimeout(resolve, 20));
		assert.deepEqual([isPlaced(1), isPlaced(100), isPlaced(1_099)], [true, true, true]);
	});
});

describe("the graph for a phone", () => {
	it("has no id of a device and no folder of a note, and the parser of the phone takes it complete", async () => {
		graphStore.upsertSource({ id: "src_aaaaaaaaaaaa", filePath: "/Users/me/Secret/Own.md", importedAt: T });
		await postShared("graph", good(), OTHER_PHONE);
		const { status, bytes, json } = await getShared("graph");
		assert.equal(status, 200);
		assert.doesNotMatch(new TextDecoder().decode(bytes), /dev_|carrier|Secret|Users/);
		const none = { lines: { nodes: [], chains: [], coverage: [], checkpoints: [] }, notes: [] };
		const got = receiveGraph(json, none, { from: "computer", carrier: "mac", now: Date.now(), familyOf: () => undefined, removed: { ids: [], notes: [] } });
		assert.deepEqual([got.skipped, got.lines.nodes.length, got.notes.map((line) => line.filePath)], [[], 3, ["Own.md", "Biology.md"]]);
		assert.equal((json as WireGraph).nodes[0]!.relayed, true, "the phone sees that another device made it");
	});
	it("a request starts the state in which no extraction erases an argument", async () => {
		graphStore.appendNode(idea(1));
		assert.equal(syncStore.isGraphSynced(), false);
		await getShared("graph");
		assert.equal(syncStore.isGraphSynced(), true);
	});
});

describe("the graph waits or stays as it is", () => {
	it("while an extraction runs", async () => {
		await postShared("graph", good());
		const before = onDisk();
		await extracting(async () => {
			for (const answer of [await postShared("graph", graph({ nodes: [idea(4)] })), await getShared("graph")]) assert.deepEqual([answer.status, answer.json.code], [409, "graph-busy"]);
			assert.equal((await manifest()).json.graph.state, "busy");
		});
		assert.deepEqual(onDisk(), before);
		assert.equal((await postShared("graph", graph({ nodes: [idea(4)] }))).status, 200);
	});
	it("when an extraction starts during the work of the worker", async () => {
		await postShared("graph", good());
		const before = onDisk();
		await extracting(async () => {
			const { running } = (globalThis as unknown as { __lhExtractionRuns: { running: Map<string, object> } }).__lhExtractionRuns;
			const run = running.get("x")!;
			running.delete("x");
			const { startGraphSync } = syncStore;
			// The extraction starts directly after the first check of the request.
			syncStore.startGraphSync = () => { startGraphSync(); running.set("x", run); };
			const answer = await postShared("graph", graph({ nodes: [idea(4)] }));
			syncStore.startGraphSync = startGraphSync;
			assert.equal(answer.json.code, "graph-busy");
		});
		assert.deepEqual(onDisk(), before);
	});
	it("when the app cannot read a file: no line and no note is lost, and the lessons still sync", async () => {
		save(L, version([user("a")]));
		await postShared("graph", good());
		const files = [LEDGER_FILES.nodes, LEDGER_FILES.chains, SOURCES_FILE];
		const texts = files.map((file) => fs.readFileSync(file, "utf8"));
		for (const file of files) {
			fs.chmodSync(file, 0o000);
			const answers = await quiet(async () => [await postShared("graph", graph({ notes: [note("src_bbbbbbbbbbbb")], nodes: [idea(4)] })), await getShared("graph")]);
			for (const answer of answers) assert.deepEqual([answer.status, answer.json.code], [409, "shared-unreadable"], file);
			const { graph: part, families } = (await quiet(() => manifest())).json;
			assert.deepEqual([part, families[0].state], [{ state: "unreadable" }, "ok"]);
			fs.chmodSync(file, 0o644);
		}
		fs.writeFileSync(SOURCES_FILE, "{ damaged");
		assert.equal((await quiet(() => postShared("graph", graph({ notes: [note("src_bbbbbbbbbbbb")] })))).json.code, "shared-unreadable");
		assert.equal(fs.readFileSync(SOURCES_FILE, "utf8"), "{ damaged");
		fs.writeFileSync(SOURCES_FILE, texts[2]!);
		assert.deepEqual(files.map((file) => fs.readFileSync(file, "utf8")), texts);
	});
	it("the first sync does not start from a file that the app cannot read", async () => {
		graphStore.appendNode(idea(1));
		const text = fs.readFileSync(LEDGER_FILES.nodes, "utf8");
		fs.chmodSync(LEDGER_FILES.nodes, 0o000);
		const answer = await quiet(() => postShared("graph", good()));
		fs.chmodSync(LEDGER_FILES.nodes, 0o644);
		assert.deepEqual([answer.json.code, fs.readFileSync(LEDGER_FILES.nodes, "utf8"), syncStore.isGraphSynced()], ["shared-unreadable", text, false]);
	});
	it("when a newer app saved it, or the list of the deleted ideas", async () => {
		await postShared("graph", good());
		const format = path.join(root, "graph", "format.json");
		const old = fs.readFileSync(format, "utf8");
		fs.writeFileSync(format, JSON.stringify({ version: 9 }));
		const disk = filesNow();
		assert.equal((await quiet(() => postShared("graph", graph({ nodes: [idea(4)] })))).status, 409);
		assert.deepEqual([filesNow(), (await quiet(() => manifest())).json.graph], [disk, { state: "newer" }]);
		fs.writeFileSync(format, old);
		fs.writeFileSync(path.join(root, "sync", "removed.json"), JSON.stringify({ version: 9, ids: [], notes: [] }));
		assert.equal((await quiet(() => postShared("graph", graph({ nodes: [idea(4)] })))).json.code, "shared-newer");
	});
	it("a line that this app cannot read, and a last line with no end, stay in the file", async () => {
		await postShared("graph", good());
		fs.appendFileSync(LEDGER_FILES.nodes, '{"future":"line"}\n{"id":"n_cut');
		const before = fs.readFileSync(LEDGER_FILES.nodes, "utf8");
		assert.equal((await postShared("graph", graph({ nodes: [idea(4)] }))).status, 200);
		assert.ok(fs.readFileSync(LEDGER_FILES.nodes, "utf8").startsWith(`${before}\n`));
		assert.equal(onDisk().nodes.length, 4);
	});
	it("the first sync keeps the lines that this app cannot read, byte for byte and in their place", async () => {
		graphStore.appendNode(idea(1));
		const strange = Buffer.concat([Buffer.from('{ broken\n  {"future":"line"}\n{"id":"n_'), Buffer.from([0xff, 0xfe]), Buffer.from('"}\n')]);
		fs.appendFileSync(LEDGER_FILES.nodes, strange);
		graphStore.appendNode(idea(2));
		fs.appendFileSync(LEDGER_FILES.nodes, '{"id":"n_cut');
		assert.equal((await getShared("graph")).status, 200);
		const bytes = fs.readFileSync(LEDGER_FILES.nodes);
		const [start, end] = [bytes.indexOf(strange), bytes.indexOf(idea(2).id)];
		assert.ok(bytes.indexOf(idea(1).id) < start && start < end, bytes.toString());
		assert.ok(bytes.toString().endsWith('\n{"id":"n_cut\n'), bytes.toString());
		assert.deepEqual([onDisk().nodes.map((line) => line.id), bytes.toString().match(/"hash"/g)?.length], [[idea(1).id, idea(2).id], 2]);
	});
	it("the first sync gives a line with a false hash its real one", async () => {
		graphStore.appendNode({ ...idea(1), hash: "false" } as never);
		await getShared("graph");
		assert.equal((JSON.parse(fs.readFileSync(LEDGER_FILES.nodes, "utf8")) as { hash: string }).hash, toStoredLine("nodes", idea(1)).hash);
	});
	it("a change of the learner during the work of the worker stays", async () => {
		await postShared("graph", good());
		const answer = postShared("graph", graph({ nodes: [idea(4), idea(1, [[NOTE, ""]], { aliases: ["again"] })] }));
		await new Promise((resolve) => setImmediate(resolve));
		deleteFromGraph((store) => store.rewriteLedgers({ nodes: store.readNodes().filter((line) => line.id !== idea(1).id), chains: [] }));
		assert.equal((await answer).status, 200);
		assert.deepEqual(onDisk().nodes.map((line) => line.name), ["Idea 2", "Idea 3", "Idea 4"]);
	});
	it("over the limit of a day, and with a full list the day counts nothing twice", async () => {
		fs.mkdirSync(path.join(root, "sync"), { recursive: true });
		fs.writeFileSync(path.join(root, "sync", "received.json"), JSON.stringify({ bytes: 0, lessons: 0, hours: [{ at: Date.now(), bytes: STORE_LIMITS.dayBytes }] }));
		assert.deepEqual([(await postShared("graph", good())).json.code, onDisk().nodes.length], ["day-limit", 0]);
		assert.equal((await postShared("organization", folders())).json.code, "day-limit");
		assert.equal((await postShared("graph", graph({}))).status, 200, "a request with nothing new passes");
	});
	it("for a stop after each change of a file: the phone repeats the request, and the result is the same", async () => {
		await postShared("graph", graph({ notes: [note("src_cccccccccccc")], nodes: [idea(8, [["src_cccccccccccc", ""]])] }));
		const start = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-shared-start-"));
		fs.cpSync(root, start, { recursive: true });
		const expected = (await postShared("graph", good())).json.hash;
		let stops = 0;
		for (let done = false; !done; stops++) {
			wipe(root);
			fs.cpSync(start, root, { recursive: true });
			const prepared = WORK.mergeGraph({ body: new TextEncoder().encode(JSON.stringify(good())), carrier: PHONE, now: Date.now(), folder: readyFolder() });
			assert.ok(prepared.state === "ready");
			done = stopAfter(stops, () => void syncStore.commitGraph(prepared.write, prepared.growth, Date.now()));
			const { nodes, chains } = onDisk();
			assert.ok(nodes.some((line) => line.name === "Idea 8"));
			for (const { premises, conclusion } of chains) for (const id of [...premises, conclusion]) assert.ok(nodes.some((line) => line.id === id), "no argument is here before its ideas");
			assert.equal((await postShared("graph", good())).json.hash, expected);
		}
		assert.ok(stops > 3, `${stops} stops`);
		fs.rmSync(start, { recursive: true });
	});
});

// ─── The folders ─────────────────────────────────────────────────────────────

const F = "folder_0b7a2c4e-1111-4222-8333-944445555666";
const G = "folder_0b7a2c4e-1111-4222-8333-944445555667";
const folder = (id: string, name: string, extra: object = {}, change = Date.now() - 5000) => ({ id, createdAt: T, value: { name, parentId: null, deleted: false, ...extra }, change, by: "phone" });
const place = (id: string, folderId: string | null, change = Date.now() - 5000) => ({ id, value: { folderId }, change, by: "phone" });
function folders(list: object[] = [folder(F, "Biology")], placements: object[] = []): object { return { folders: list, placements }; }

describe("the folders of a phone", () => {
	it("come in with their mark, and the answer has the hash of the disk", async () => {
		sourceOrganizationStore.write({ version: 1, folders: [{ id: G, name: "Mine", parentId: null, createdAt: T, importPath: "/Users/me/Notes" }], placements: {} });
		const answer = await postShared("organization", folders([folder(F, "Biology", { parentId: G })], [place(NOTE, F)]));
		assert.equal(answer.status, 200, JSON.stringify(answer.json));
		const { hash, ...rest } = answer.json;
		assert.deepEqual(rest, { full: 0, early: false, placesLeftOut: 0 });
		const read = sourceOrganizationStore.read();
		assert.deepEqual([read.folders.map((f) => [f.name, f.parentId]), read.placements[NOTE]?.folderId], [[["Mine", null], ["Biology", G]], F]);
		assert.deepEqual(syncStore.readSyncedOrganization().folders.map(markIn), [undefined, PHONE]);
		const sent = await getShared("organization", OTHER_PHONE);
		assert.doesNotMatch(new TextDecoder().decode(sent.bytes), /dev_|carrier|Users|importPath/);
		assert.equal(organizationHash(parseOrganization(sent.json)), hash);
		assert.deepEqual((await manifest()).json.organization, { state: "ok", hash });
	});
	it("the same request again changes no file", async () => {
		const request = folders([folder(F, "Biology")], [place(NOTE, F)]);
		const first = await postShared("organization", request);
		const inode = () => fs.statSync(SOURCE_ORGANIZATION_FILE).ino;
		const [disk, totals, file] = [filesNow(), receivedTotals(), inode()];
		assert.ok(totals.totalBytes > 0);
		assert.deepEqual([(await postShared("organization", request)).json, filesNow(), receivedTotals(), inode()], [first.json, disk, totals, file]);
	});
	it("a delete applies only to an empty folder", async () => {
		await postShared("organization", folders([folder(F, "Full"), folder(G, "Empty")]));
		writeLessonFolders(new Map([[L, { value: F, change: 1, by: "computer" }]]), Date.now());
		await postShared("organization", folders([folder(F, "Full", { deleted: true }, Date.now()), folder(G, "Empty", { deleted: true }, Date.now())]));
		assert.deepEqual(sourceOrganizationStore.read().folders.map((f) => f.name), ["Full"]);
		assert.equal(sourceOrganizationStore.read().placements[L]?.folderId, F, "the lesson stays in its folder");
	});
	it("a number far in the future changes no name, and the answer says so", async () => {
		await postShared("organization", folders([folder(F, "Biology")]));
		const answer = await postShared("organization", folders([folder(F, "Far", {}, Date.now() + 3 * DAY_MS)]));
		assert.deepEqual([answer.json.early, sourceOrganizationStore.read().folders[0]!.name], [true, "Biology"]);
	});
	it("a change of the learner during the work of the worker stays", async () => {
		await postShared("organization", folders([folder(F, "Biology")]));
		const answer = postShared("organization", folders([folder(G, "New")]));
		await new Promise((resolve) => setImmediate(resolve));
		const now = sourceOrganizationStore.read();
		sourceOrganizationStore.write({ ...now, folders: now.folders.map((f) => ({ ...f, name: "Mine" })) });
		assert.equal((await answer).status, 200);
		assert.deepEqual(sourceOrganizationStore.read().folders.map((f) => f.name), ["Mine", "New"]);
	});
	it("folders that were not saved do not count for the limits", async () => {
		await postShared("organization", folders([folder(F, "Biology")]));
		const totals = receivedTotals();
		const { commitOrganization } = syncStore;
		syncStore.commitOrganization = () => false;
		const answer = await postShared("organization", folders([folder(G, "New")]));
		syncStore.commitOrganization = commitOrganization;
		assert.deepEqual([answer.status, answer.json.code, receivedTotals()], [429, "try-later", totals]);
	});
	it("a damaged list stays as it is, and the graph and the ledger still sync", async () => {
		fs.mkdirSync(path.dirname(SOURCE_ORGANIZATION_FILE), { recursive: true });
		fs.writeFileSync(SOURCE_ORGANIZATION_FILE, "{ damaged");
		for (const answer of await quiet(async () => [await postShared("organization", folders()), await getShared("organization")])) assert.deepEqual([answer.status, answer.json.code], [409, "shared-unreadable"]);
		assert.equal(fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8"), "{ damaged");
		const { organization, graph: lines, practice } = (await quiet(() => manifest())).json;
		assert.deepEqual([organization.state, lines.state, practice.state], ["unreadable", "ok", "ok"]);
		assert.equal((await postShared("graph", good())).status, 200);
	});
	it("one folder with a form that the other app refuses does not stop the others", async () => {
		sourceOrganizationStore.write({ version: 1, folders: [{ id: "old-folder", name: "Old", parentId: null, createdAt: T }, { id: F, name: "Biology", parentId: null, createdAt: T }], placements: {} });
		const sent = await getShared("organization");
		assert.deepEqual(parseOrganization(sent.json).folders.map((f) => f.id), [F]);
		assert.equal((await postShared("organization", folders([]))).json.placesLeftOut, 1);
	});
	it("a stop during the save leaves the old list or the new one", async () => {
		await postShared("organization", folders([folder(F, "Biology")]));
		const old = fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8");
		for (let stops = 0, done = false; !done; stops++) {
			fs.writeFileSync(SOURCE_ORGANIZATION_FILE, old);
			const prepared = WORK.mergeFolders({ body: new TextEncoder().encode(JSON.stringify(folders([folder(G, "New")]))), carrier: PHONE, now: Date.now(), folder: readyFolder() });
			assert.ok(prepared.state === "ready");
			done = stopAfter(stops, () => void syncStore.commitOrganization(prepared.write));
			assert.ok([1, 2].includes(sourceOrganizationStore.read().folders.length));
			assert.equal((await postShared("organization", folders([folder(G, "New")]))).status, 200);
			assert.equal(sourceOrganizationStore.read().folders.length, 2);
		}
	});
});

// ─── The ledger ──────────────────────────────────────────────────────────────

describe("the practice ledger for a phone", () => {
	const done = (stepId: string, extra: object = {}): PracticeEvent => ({ type: "completed", lessonChatId: L, stepId, at: T, ...extra });
	it("has the word \"phone\" for each phone, and the hash of the manifest", async () => {
		practiceReviewStore.appendEvents([{ type: "backfill", version: 1, at: T }, done("mine"), done("theirs", { device: OTHER_PHONE })]);
		const sent = await getShared("practice");
		assert.deepEqual(sent.json, [{ type: "completed", lessonChatId: L, stepId: "mine", at: T }, { type: "completed", lessonChatId: L, stepId: "theirs", at: T, device: "phone" }]);
		assert.equal(parseLedger(sent.json, Date.now()).length, 2);
		assert.deepEqual((await manifest()).json.practice, { state: "ok", hash: ledgerHash(sent.json as never) });
	});
	it("a new line changes the hash in the manifest", async () => {
		practiceReviewStore.appendEvents([done("first")]);
		const before = (await manifest()).json.practice.hash;
		practiceReviewStore.appendEvents([done("mine")]);
		assert.notEqual((await manifest()).json.practice.hash, before);
	});
	it("the first manifest has the lessons from before the ledger", async () => {
		save(L, version([teach("a", "a", Date.now() - 2000), teach("b", "b", Date.now() - 1000)], { tree: { nodes: [{ id: "a", title: "a" }, { id: "b", title: "b" }], edges: [], version: 1 } }));
		const { practice } = (await manifest()).json;
		const lines = (await getShared("practice")).json;
		assert.deepEqual([lines.length, practice], [1, { state: "ok", hash: ledgerHash(lines) }]);
	});
	it("lessons that cannot be read for the ledger stop only its part of the manifest", async () => {
		save(L, version([user("a")]));
		const { appendEvents } = practiceReviewStore;
		practiceReviewStore.appendEvents = () => { throw new Error("a disk error"); };
		const { practice, graph: lines, families } = (await quiet(() => manifest())).json;
		practiceReviewStore.appendEvents = appendEvents;
		assert.deepEqual([practice, lines.state, families[0].state], [{ state: "busy" }, "ok", "ok"]);
	});
	describe("the first read of the old lessons", () => {
		/** How often the server thread reads all lessons and the full ledger. */
		const counted = async (work: (reads: { lessons: number; ledger: number }) => Promise<void>) => {
			const reads = { lessons: 0, ledger: 0 };
			const { getChat } = chatStore;
			const { appendEvents, readEvents } = practiceReviewStore;
			chatStore.getChat = (id) => { reads.lessons++; return getChat(id); };
			practiceReviewStore.readEvents = () => { reads.ledger++; return readEvents(); };
			try { await quiet(() => work(reads)); } finally { Object.assign(chatStore, { getChat }); Object.assign(practiceReviewStore, { appendEvents, readEvents }); }
		};
		it("comes one time, also when the ledger gets new lines", () => counted(async (reads) => {
			save(L, version([user("a")]));
			for (let i = 0; i < 3; i++) {
				assert.equal((await manifest()).json.practice.state, "ok");
				practiceReviewStore.appendEvents([done(`s${i}`)]);
			}
			await getShared("practice");
			assert.deepEqual(reads, { lessons: 1, ledger: 1 });
		}));
		it("comes again for a new ledger file, for example after the learner put an old one back", () => counted(async (reads) => {
			save(L, version([user("a")]));
			await manifest();
			fs.rmSync(PRACTICE_LEDGER_FILE);
			assert.equal((await manifest()).json.practice.state, "ok");
			fs.rmSync(PRACTICE_LEDGER_FILE);
			fs.writeFileSync(PRACTICE_LEDGER_FILE, `${JSON.stringify(done("a step of an old ledger"))}\n`.repeat(9));
			await manifest();
			assert.deepEqual(reads, { lessons: 3, ledger: 3 });
			assert.ok(practiceReviewStore.readEvents().some((event) => event.type === "backfill"));
		}));
		it("comes again for another text in the same file, also when it is larger, and not when the marker is still there", () => counted(async (reads) => {
			save(L, version([user("a")]));
			const line = `${JSON.stringify(done("a step of an old ledger"))}\n`;
			await manifest();
			const { ino } = fs.statSync(PRACTICE_LEDGER_FILE);
			fs.writeFileSync(PRACTICE_LEDGER_FILE, line.repeat(9));
			assert.equal(fs.statSync(PRACTICE_LEDGER_FILE).ino, ino, "as on Linux, where a new file can have the number of the old one");
			await manifest();
			assert.equal(reads.lessons, 2);
			await manifest();
			practiceReviewStore.appendEvents([done("later")]);
			await manifest();
			assert.deepEqual(reads, { lessons: 2, ledger: 2 });
			assert.ok(practiceReviewStore.readEvents().some((event) => event.type === "backfill"));
		}));
		it("does not take a step with this name, or a broken line, for the marker", () => counted(async (reads) => {
			save(L, version([user("a")]));
			const marker = JSON.stringify({ type: "backfill", version: 1, at: T });
			fs.mkdirSync(path.dirname(PRACTICE_LEDGER_FILE), { recursive: true });
			fs.writeFileSync(PRACTICE_LEDGER_FILE, `${JSON.stringify(done("backfill"))}\n${marker.slice(0, -3)}\n${marker}`);
			for (let i = 0; i < 3; i++) {
				await manifest();
				practiceReviewStore.appendEvents([done(`s${i}`)]);
			}
			assert.deepEqual(reads, { lessons: 0, ledger: 1 });
			fs.writeFileSync(PRACTICE_LEDGER_FILE, `${JSON.stringify(done("backfill"))}\n${JSON.stringify(done("s0")).repeat(9)}`);
			await manifest();
			assert.deepEqual(reads, { lessons: 1, ledger: 2 }, "the marker is gone, and the step is not the marker");
		}));
		it("reads each line one time in the search for the marker", (t) => counted(async () => {
			save(L, version([user("a")]));
			fs.mkdirSync(path.dirname(PRACTICE_LEDGER_FILE), { recursive: true });
			const step = "backfill ".repeat(50);
			fs.writeFileSync(PRACTICE_LEDGER_FILE, `${JSON.stringify(done(step))}\n`);
			const parse = t.mock.method(JSON, "parse");
			await manifest();
			const reads = parse.mock.calls.filter(({ arguments: [text] }) => String(text).includes(step)).length;
			assert.ok(reads > 0 && reads <= 3, `${reads} reads of one line`);
		}));
		it("after a failed write, the next try comes a minute later, and not with each request", (t) => counted(async (reads) => {
			save(L, version([user("a")]));
			const { appendEvents } = practiceReviewStore;
			practiceReviewStore.appendEvents = () => { throw new Error("a disk error"); };
			for (let i = 0; i < 3; i++) assert.equal((await manifest()).json.practice.state, "busy");
			assert.deepEqual(reads, { lessons: 1, ledger: 1 });
			practiceReviewStore.appendEvents = appendEvents;
			const now = Date.now();
			t.mock.method(Date, "now", () => now + 60_000);
			assert.equal((await manifest()).json.practice.state, "ok");
			assert.equal(reads.lessons, 2);
		}));
	});
	it("takes no line from a phone: there is no such request", async () => {
		assert.deepEqual(Object.keys(await import("#server/routes/sync/practice.ts")), ["GET"]);
	});
});

describe("each request for what the lessons share", () => {
	it("needs a device id", async () => {
		for (const name of ["graph", "organization", "practice"] as const) assert.equal((await getShared(name, null)).status, 401);
		for (const name of ["graph", "organization"] as const) assert.equal((await postShared(name, good(), null)).status, 401);
		assert.equal(onDisk().nodes.length, 0);
	});
	it("with a bad or too large body gets a fixed code, and nothing changes", async () => {
		const deep = `{"nodes":${"[".repeat(200)}${"]".repeat(200)}}`;
		for (const name of ["graph", "organization"] as const) {
			await postShared(name, name === "graph" ? good() : folders());
			const disk = filesNow();
			for (const [request, status, code] of [["{", 400, "bad-body"], ["[]", 400, "bad-body"], [deep, 400, "bad-body"], [new Uint8Array(SERVICE_LIMITS.bodyBytes), 413, "too-large"]] as const) {
				const answer = await postShared(name, request);
				assert.deepEqual([answer.status, answer.json.code], [status, code], name);
			}
			assert.deepEqual(filesNow(), disk);
		}
	});
	it("too many requests get 429", async () => {
		const known = (globalThis as unknown as { __lhSyncRequests: Map<string, number[]> }).__lhSyncRequests;
		known.set(" graph", Array.from({ length: SERVICE_LIMITS.lessonRequests }, () => Date.now()));
		assert.deepEqual([(await getShared("graph")).status, (await getShared("organization")).status], [429, 200]);
	});
	it("the list of the skipped lines always fits in an answer", () => {
		const line: SkippedLine = { kind: "nodes", hash: "a".repeat(64), reason: "waiting", needs: Array.from({ length: 500 }, (_, n) => ({ kind: "message", family: L, id: `m${n}` })) };
		const skipped = Array.from({ length: 20 }, () => line);
		assert.equal(shortSkipped(skipped), skipped);
		const short = shortSkipped(skipped, 20_000);
		assert.ok(JSON.stringify(short).length < 20_000);
		assert.deepEqual([short.length, short[0]!.needs![0]], [20, line.needs![0]]);
	});
	it("a lesson in the Trash hides its ideas also after the phone sent them again", async () => {
		save(L, version([user("a"), reply("b")]));
		await postShared("graph", graph({ nodes: [idea(1, [[L, "b"]])] }));
		moveChatsToTrash([L], "delete-nodes");
		await postShared("graph", graph({ nodes: [idea(1, [[L, "b"]]), idea(1, [[L, "b"]], { aliases: ["more"] })] }));
		assert.deepEqual([shownGraphStore.readNodes().length, onDisk().nodes.length], [0, 2]);
		const [entry] = syncStore.listTrash();
		syncStore.restoreFromTrash(new Map([[L, new Set([entry!.key])]]));
		assert.equal(shownGraphStore.readNodes().length, 2);
		assert.equal(trashKey(syncStore.readFamily(L).state === "ok" ? (syncStore.readFamily(L) as { family: { versions: SyncVersion[] } }).family.versions[0]! : version([])), entry!.key);
	});
});
