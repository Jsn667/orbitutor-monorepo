/**
 * The Trash in real files (ADR 0005, section 4): its days, the view of the
 * graph, and the ideas that leave the files after it. Also the removal list and
 * the numbers of the received data.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { GraphNode } from "@orbitutor/core";
import { emptyTrash, mergeFamily, newFamily, SYNC_LIMITS, type SyncFamily, type SyncVersion } from "@orbitutor/core/sync/index";
import { idsOf, iso, NOW, user, version } from "./helpers/sync-records.ts";
import { stopAfter, withDiskError } from "./helpers/sync-disk.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-trash-"));
process.env.LH_DATA_DIR = root;
const { chatStore } = await import("../src/store/chats.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { readFamily, updateFamily } = await import("../src/store/sync-records.ts");
const { syncStore } = await import("../src/store/sync-store.ts");
const { moveChatsToTrash } = await import("../src/server/trash.ts");
const { keepsRedundantChains, shownGraphStore } = await import("../src/server/shown-graph.ts");
const { strangeFamilies } = await import("../src/store/sync-trash.ts");
const { countReceived, receivedTotals, versionsThatFit } = await import("../src/store/sync-received.ts");

const clean = () => { for (const name of fs.readdirSync(root)) fs.rmSync(path.join(root, name), { recursive: true, force: true }); };
beforeEach(clean);
after(() => fs.rmSync(root, { recursive: true, force: true }));

const DAYS = SYNC_LIMITS.trashDays;
const familyFile = (id: string) => path.join(root, "sync", "families", `${id}.jsonl`);
const day = (n: number) => iso(Date.UTC(2030, 0, 1 + n)).slice(0, 10);
const node = (id: string, evidence: [string, string][]): GraphNode => ({ id, name: id, statement: `${id} statement`, aliases: [], createdAt: iso(NOW), provenance: evidence.map(([chatId, messageId]) => ({ chatId, messageId })) });
function lesson(title: string, ids = "a b"): string {
	const { id } = chatStore.createChat(title);
	chatStore.saveMessages(id, ids.split(" ").map((m) => user(m)));
	return id;
}
const family = (id: string): SyncFamily => {
	const read = readFamily(id);
	assert.equal(read.state, "ok");
	return (read as { family: SyncFamily }).family;
};
/** What a notice shows: all versions in the Trash. */
function shownOf(): Map<string, Set<string>> {
	const out = new Map<string, Set<string>>();
	for (const { family: id, key } of syncStore.listTrash()) out.set(id, (out.get(id) ?? new Set()).add(key));
	return out;
}
const inFiles = () => graphStore.readNodes().map((line) => line.id);
const shownIds = () => shownGraphStore.readNodes().map((line) => line.id);
const quiet = <T>(work: () => T): T => { const { error, warn } = console; console.error = console.warn = () => undefined; try { return work(); } finally { Object.assign(console, { error, warn }); } };
/** A phone deletes the lesson. */
const phoneDeletes = (id: string, ids: string) => updateFamily(id, (mine) => mergeFamily(id, mine, { versions: [], deletes: [{ id: "d-phone", family: id, messageIds: ids.split(" "), mode: "delete-nodes", cancelled: false }] }, { from: "phone", carrier: "p1", now: NOW }, () => []).family);

describe("the days of the Trash", () => {
	it("a delete by the learner starts them at once, and the lesson goes after the last day of use", () => {
		const id = lesson("Tides");
		moveChatsToTrash([id], "preserve-graph");
		assert.deepEqual(syncStore.listTrash().map(({ family: f, name, daysLeft, carrier }) => ({ f, name, daysLeft, carrier })), [{ f: id, name: "Tides", daysLeft: DAYS, carrier: undefined }]);
		for (let n = 0; n < DAYS - 1; n++) assert.equal(syncStore.passDay(day(n)), 0);
		assert.deepEqual([syncStore.listTrash()[0]?.daysLeft, idsOf(family(id).trash[0]?.version)], [1, "a b"]);
		syncStore.passDay(day(DAYS));
		assert.deepEqual([syncStore.listTrash(), family(id).deletes.length], [[], 1]);
	});
	it("the same day, a day before it and a clock that moves 10 years count at most one time", () => {
		const id = lesson("Tides");
		moveChatsToTrash([id], "preserve-graph");
		for (const today of ["2040-01-01", "2040-01-01", "2039-12-31", "2030-01-01"]) syncStore.passDay(today);
		assert.equal(syncStore.listTrash()[0]?.daysLeft, DAYS - 1);
	});
	it("a delete by a phone waits for the learner, also for 10 years, and \"OK\" starts only the shown versions", () => {
		const [one, two] = [lesson("One"), lesson("Two", "c d")];
		phoneDeletes(one, "a b");
		const shown = shownOf();
		phoneDeletes(two, "c d");
		for (let n = 0; n < 100; n++) syncStore.passDay(day(n * 37));
		assert.deepEqual(syncStore.listTrash().map((entry) => entry.daysLeft), [null, null]);
		assert.equal(syncStore.startDays(shown), 0);
		assert.deepEqual(new Map(syncStore.listTrash().map((entry) => [entry.family, entry.daysLeft])), new Map([[one, DAYS], [two, null]]));
	});
	it("a day writes only the head, and the versions keep their bytes", () => {
		const id = lesson("Tides");
		moveChatsToTrash([id], "preserve-graph");
		const bodyOf = () => fs.readFileSync(familyFile(id), "utf8").split("\n").slice(1).join("\n");
		const before = bodyOf();
		syncStore.passDay(day(0));
		assert.equal(bodyOf(), before);
		assert.equal(family(id).trash.length, 1);
	});
	it("one damaged family does not stop the days of the others", () => {
		const [bad, good] = [lesson("Bad"), lesson("Good", "c d")];
		moveChatsToTrash([bad, good], "preserve-graph");
		fs.appendFileSync(familyFile(bad), "x");
		quiet(() => syncStore.passDay(day(0)));
		assert.deepEqual(syncStore.listTrash().map(({ family: f, daysLeft }) => [f, daysLeft]), [[good, DAYS - 1]]);
	});
});

describe("restore and erase", () => {
	/** An idea of the lesson alone, a shared idea, and an idea of the other lesson. */
	function world() {
		const [id, other] = [lesson("Tides"), lesson("Moon", "m n")];
		for (const line of [node("alone", [[id, "a"]]), node("shared", [[id, "b"], [other, "m"]]), node("other", [[other, "n"]])]) graphStore.appendNode(line);
		graphStore.appendChain({ id: "arg_1", premises: ["alone"], conclusion: "shared", createdAt: iso(NOW), provenance: [{ chatId: id, messageId: "b" }] });
		graphStore.writePositions({ alone: { x: 1, y: 1 }, shared: { x: 2, y: 2 } });
		return { id, other };
	}
	it("hides the ideas while the files keep them, and a restore brings all back", () => {
		const { id } = world();
		const files = ["nodes", "chains"].map((name) => fs.readFileSync(path.join(root, "graph", `${name}.jsonl`)));
		const { stats } = moveChatsToTrash([id], "delete-nodes");
		assert.deepEqual([stats.nodesRemoved, stats.chainsRemoved], [1, 1]);
		assert.deepEqual([shownIds(), shownGraphStore.readChains(), Object.keys(shownGraphStore.readPositions()), keepsRedundantChains()], [["shared", "other"], [], ["shared"], true]);
		assert.deepEqual(["nodes", "chains"].map((name) => fs.readFileSync(path.join(root, "graph", `${name}.jsonl`))), files);
		assert.equal(syncStore.restoreFromTrash(shownOf()), 0);
		assert.deepEqual([shownIds(), shownGraphStore.readChains().length, chatStore.getChat(id)?.title, keepsRedundantChains()], [["alone", "shared", "other"], 1, "Tides", false]);
	});
	it("\"preserve-graph\" hides nothing, and erases nothing later", () => {
		const { id } = world();
		moveChatsToTrash([id], "preserve-graph");
		assert.equal(shownIds().length, 3);
		assert.equal(syncStore.eraseFromTrash(), 0);
		assert.deepEqual([inFiles().length, syncStore.listTrash()], [3, []]);
	});
	it("an empty Trash erases the ideas, their places and the jobs, and puts nothing on the removal list", () => {
		const { id } = world();
		const job = jobStore.createJob({ kind: "research", chatId: id, toolCallId: "c" });
		moveChatsToTrash([id], "delete-nodes");
		assert.ok(jobStore.getJob(job.id));
		assert.equal(syncStore.eraseFromTrash(), 0);
		assert.deepEqual([inFiles(), graphStore.readChains(), Object.keys(graphStore.readPositions())], [["shared", "other"], [], ["shared"]]);
		assert.deepEqual([jobStore.getJob(job.id), syncStore.readRemoved(), family(id).deletes[0]?.heldIds], [null, { ids: [], notes: [] }, ["a", "b"]]);
		// Another device sends the idea again: it stays hidden.
		graphStore.appendNode(node("alone", [[id, "a"]]));
		assert.deepEqual(shownIds(), ["shared", "other"]);
	});
	it("one version can leave the Trash alone", () => {
		const { id, other } = world();
		moveChatsToTrash([id, other], "preserve-graph");
		const shown = shownOf();
		shown.delete(other);
		syncStore.eraseFromTrash(shown);
		assert.deepEqual(syncStore.listTrash().map((entry) => entry.family), [other]);
	});
	it("a lesson that a delete record hides does not hide the messages that the learner has in another version", () => {
		const { id } = world();
		updateFamily(id, (mine) => ({ ...mine!, versions: [...mine!.versions, version([user("a"), user("z")])] }));
		moveChatsToTrash([id], "delete-nodes");
		assert.deepEqual(shownIds(), ["alone", "shared", "other"]);
	});
	it("a stop after each change of a file: the ideas are complete or gone, and the next start ends the work", () => {
		for (let stops = 0, done = false; !done; stops++) {
			clean();
			const { id } = world();
			moveChatsToTrash([id], "delete-nodes");
			done = stopAfter(stops, () => syncStore.eraseFromTrash());
			const trash = syncStore.listTrash().length;
			if (trash === 1) assert.equal(inFiles().length, 3, `a lesson in the Trash has its ideas, stop ${stops}`);
			assert.equal(syncStore.finishErasing(), 0);
			assert.equal(inFiles().length, trash === 1 ? 3 : 2, `stop ${stops}`);
			assert.deepEqual([Object.keys(graphStore.readPositions()).length, shownIds()], [trash === 1 ? 2 : 1, ["shared", "other"]]);
		}
	});
	it("a full disk while the ideas leave the files: the app tries again later", () => {
		const { id } = world();
		moveChatsToTrash([id], "delete-nodes");
		assert.equal(withDiskError("ENOSPC", (name, file) => name === "renameSync" && file.endsWith("nodes.jsonl"), () => syncStore.eraseFromTrash()), 1);
		assert.equal(inFiles().length, 3);
		assert.equal(syncStore.passDay(day(0)), 0);
		assert.equal(inFiles().length, 2);
	});
	it("a graph of a newer app stops the erase, and the lesson stays in the Trash", () => {
		const { id } = world();
		moveChatsToTrash([id], "delete-nodes");
		const file = fs.readdirSync(path.join(root, "graph")).find((name) => name.endsWith(".json") && name.includes("format"))!;
		const saved = fs.readFileSync(path.join(root, "graph", file));
		fs.writeFileSync(path.join(root, "graph", file), JSON.stringify({ version: 99 }));
		assert.deepEqual(quiet(() => [readFamily(id), syncStore.eraseFromTrash()]), [{ state: "newer" }, 1]);
		assert.equal(syncStore.listTrash().length, 1);
		fs.writeFileSync(path.join(root, "graph", file), saved);
		assert.equal(syncStore.eraseFromTrash(), 0);
		assert.equal(inFiles().length, 2);
	});
});

describe("delete records of other devices", () => {
	const strange = (id: string, carrier: string) => updateFamily(id, (mine) => mergeFamily(id, mine, { versions: [], deletes: [{ id: `d-${carrier}`, family: id, messageIds: ["a", "b"], mode: "delete-nodes", cancelled: false }] }, { from: "phone", carrier, now: NOW }, () => []).family);
	const unknown = "chat_mv27rrra_feff23b7";
	it("a record of an unknown lesson hides nothing, and it is in the list of the unknown families", () => {
		graphStore.appendNode(node("n", [[unknown, "a"]]));
		strange(unknown, "p1");
		assert.deepEqual([shownIds(), strangeFamilies().map((f) => f.id), syncStore.knowsFamily(unknown)], [["n"], [unknown], false]);
	});
	it("after the learner removes the device, a lesson that its record blocked can arrive", () => {
		strange(unknown, "p1");
		strange(unknown, "p2");
		const arrive = () => updateFamily(unknown, (mine) => mergeFamily(unknown, mine, { versions: [version([user("a"), user("b")])], deletes: [] }, { from: "phone", carrier: "p3", now: NOW }, () => []).family).versions.length;
		assert.equal(arrive(), 0);
		updateFamily(unknown, (mine) => ({ ...emptyTrash(mine!).family, deletes: mine!.deletes.map((record) => ({ ...record, heldIds: [] })) }));
		assert.equal(syncStore.forgetDevice("p1"), 0);
		assert.deepEqual(family(unknown).deletes.map((record) => record.carrier), ["p2"]);
		syncStore.forgetDevice("p2");
		assert.deepEqual(readFamily(unknown), { state: "missing" });
		assert.equal(arrive(), 1);
	});
	it("a record that moved a lesson stays, and the lesson stays in the Trash", () => {
		const id = lesson("Tides");
		phoneDeletes(id, "a b");
		syncStore.forgetDevice("p1");
		assert.deepEqual([family(id).deletes.length, family(id).trash.length], [1, 1]);
	});
});

describe("the start with large and damaged families", () => {
	it("reads the heads only, and one bad file stops nothing", () => {
		const big = "x".repeat(8 * 1024 * 1024);
		const ids = [lesson("One"), lesson("Two", "c d")];
		for (const id of ids) {
			const record = chatStore.getChat(id)!;
			chatStore.saveMessages(id, [...record.messages, user(`${id}-big`, { content: big })]);
		}
		moveChatsToTrash(ids, "delete-nodes");
		fs.writeFileSync(familyFile("chat_mv27rrra_feff23b8"), "{ not a family");
		let bytes = 0;
		const { readSync, readFileSync } = fs;
		quiet(() => {
			fs.readSync = ((...args: Parameters<typeof readSync>) => { const n = readSync(...args); bytes += n; return n; }) as typeof fs.readSync;
			fs.readFileSync = ((...args: Parameters<typeof readFileSync>) => { const out = readFileSync(...args); bytes += out.length; return out; }) as typeof fs.readFileSync;
			try {
				assert.equal(syncStore.recoverFamilies(), 0);
				assert.equal(syncStore.listTrash().length, 2);
				syncStore.hidingFamilies();
			} finally {
				Object.assign(fs, { readSync, readFileSync });
			}
		});
		assert.ok(bytes < 1024 * 1024, `the start read ${bytes} bytes`);
	});
});

describe("the removal list", () => {
	it("keeps each id and each note one time, and a line that is still there leaves it at the start", () => {
		graphStore.appendNode(node("still", [["x", "y"]]));
		const note = { id: "src_1", importedAt: iso(NOW) };
		syncStore.addRemoved(["n_1", "still"], [note]);
		syncStore.addRemoved(["n_1"], [note]);
		assert.deepEqual(syncStore.readRemoved(), { ids: ["n_1", "still"], notes: [note] });
		syncStore.checkRemoved();
		assert.deepEqual(syncStore.readRemoved(), { ids: ["n_1"], notes: [note] });
		// The learner imports the note again: another time, so the old one stays on the list.
		graphStore.upsertSource({ id: "src_1", filePath: "a.md", importedAt: iso(NOW + 1) });
		syncStore.checkRemoved();
		assert.equal(syncStore.readRemoved().notes.length, 1);
	});
	it("a damaged list stays under another name, and a newer one refuses", () => {
		const file = path.join(root, "sync", "removed.json");
		syncStore.addRemoved(["n_1"]);
		fs.writeFileSync(file, "{");
		quiet(() => assert.deepEqual(syncStore.readRemoved(), { ids: [], notes: [] }));
		assert.equal(fs.readFileSync(`${file}.damaged`, "utf8"), "{");
		fs.writeFileSync(file, JSON.stringify({ version: 9 }));
		assert.throws(() => syncStore.addRemoved(["n_2"]), /newer version of OrbiTutor/);
		assert.equal(fs.readFileSync(file, "utf8"), JSON.stringify({ version: 9 }));
	});
});

describe("the limits of the received data", () => {
	const mine = newFamily("chat_mv27rrra_feff23b6", [version([user("a"), user("b")])]);
	const long = (last: string, size: number): SyncVersion => version([user("a"), user("b"), user(last, { content: "x".repeat(size) })]);
	it("refuses only the new versions of another device, and a longer version costs only its new messages", () => {
		const limit = 6000;
		const fits = versionsThatFit(mine, [long("c", 2000), version([user("q", { content: "x".repeat(9000) })]), version([user("a")])], limit);
		assert.deepEqual([fits.versions.map(idsOf), fits.full], [["a b c", "a"], 1]);
		const full = { ...mine, versions: [long("c", 9000)] };
		assert.deepEqual(versionsThatFit(full, [version([user("a"), user("b")])], limit), { versions: [version([user("a"), user("b")])], full: 0 }, "a known start costs nothing");
		assert.equal(versionsThatFit(full, [long("d", 10)], limit).full, 1);
	});
	it("counts versions, unknown delete records and other texts of other devices, by hour and in total, also after a restart", () => {
		const foreign = { ...version([user("z")]), carrier: "p" };
		const record = { id: "d", family: mine.id, messageIds: ["k"], mode: "delete-nodes" as const, cancelled: false, heldIds: [], carrier: "p" };
		countReceived(null, { ...mine, versions: [foreign] }, NOW);
		const first = receivedTotals(NOW);
		assert.ok(first.totalBytes > 100 && first.dayBytes === first.totalBytes && first.totalLessons === 1);
		countReceived(null, { ...newFamily("x"), deletes: [record] }, NOW + 1);
		countReceived(mine, { ...mine, otherTexts: [{ carrier: "p", message: user("a") }] }, NOW + 2);
		countReceived(mine, { ...mine, versions: [...mine.versions, version([user("own")])] }, NOW + 3);
		const all = receivedTotals(NOW);
		assert.ok(all.totalBytes > first.totalBytes);
		assert.equal(all.totalLessons, 1);
		assert.deepEqual(receivedTotals(NOW + 25 * 60 * 60 * 1000), { ...all, dayBytes: 0 });
		assert.equal(receivedTotals(NOW - 60 * 60 * 1000).dayBytes, all.dayBytes, "a clock that goes back gives no more place");
	});
	it("a request over the limit of a family: the delete records and the versions that fit come in, and the lesson of the learner stays", () => {
		const id = lesson("Tides");
		const record = { id: "d", family: id, messageIds: ["q"], mode: "delete-nodes" as const, cancelled: false };
		const arrival = { from: "phone" as const, carrier: "p", now: NOW };
		const answer = syncStore.receiveFamily(id, { versions: [version([user("a"), user("z")]), version([user("k", { content: "x".repeat(50_000) })])], deletes: [record] }, arrival, 20_000);
		assert.deepEqual([answer.tooLarge, answer.full, family(id).versions.map(idsOf).sort(), family(id).deletes.map((d) => d.id)], [1, 0, ["a b", "a z"], ["d"]]);
		assert.ok(receivedTotals(NOW).totalBytes > 0);
		const total = receivedTotals(NOW);
		syncStore.receiveFamily(id, { versions: [version([user("a"), user("z")])], deletes: [record] }, arrival, 20_000);
		assert.deepEqual(receivedTotals(NOW), total, "the same request again costs nothing");
		// The learner continues a lesson over the limit.
		chatStore.saveMessages(id, [user("a"), user("b"), user("c", { content: "y".repeat(50_000) })]);
		assert.equal(family(id).versions.some((v) => idsOf(v) === "a b c"), true);
	});
	it("damaged numbers start again from 0", () => {
		countReceived(null, { ...mine, versions: [{ ...version([user("z")]), carrier: "p" }] }, NOW);
		fs.writeFileSync(path.join(root, "sync", "received.json"), "{");
		assert.deepEqual(quiet(() => receivedTotals(NOW)), { dayBytes: 0, totalBytes: 0, totalLessons: 0 });
	});
});
