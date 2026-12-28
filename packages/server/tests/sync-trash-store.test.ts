/**
 * The Trash in real files (ADR 0005, section 4): its days, the view of the
 * graph, and the ideas that leave the files after it. Also the removal list and
 * the numbers of the received data.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { GraphNode } from "@orbitutor/core";
import { emptyTrash, mergeFamily, newFamily, SYNC_LIMITS, trashKey, type SyncFamily, type SyncVersion } from "@orbitutor/core/sync/index";
import { idsOf, iso, NOW, thread, user, version } from "./helpers/sync-records.ts";
import { stopAfter, withDiskError, withoutDiskSync } from "./helpers/sync-disk.ts";

withoutDiskSync();

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-trash-"));
process.env.LH_DATA_DIR = root;
const { chatStore } = await import("../src/store/chats.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { readFamily } = await import("../src/store/sync-load.ts");
const { updateFamily } = await import("../src/store/sync-records.ts");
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
const daysFile = path.join(root, "sync", "days.json");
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
	it("a day writes only the small file of the days", () => {
		const ids = Array.from({ length: 5 }, (_, n) => lesson(`L${n}`, `m${n}`));
		moveChatsToTrash(ids, "preserve-graph");
		const before = ids.map((id) => fs.readFileSync(familyFile(id)));
		const written: string[] = [];
		withDiskError("none", (name, file) => { if (name === "renameSync") written.push(path.basename(file)); return false; }, () => {
			for (let n = 0; n < 3; n++) assert.equal(syncStore.passDay(day(n)), 0);
			syncStore.passDay(day(2));
		});
		assert.deepEqual(written, ["days.json", "days.json", "days.json"]);
		assert.deepEqual([ids.map((id) => fs.readFileSync(familyFile(id))), syncStore.listTrash().map((entry) => entry.daysLeft)], [before, ids.map(() => DAYS - 3)]);
	});
	it("with no version that counts its days, a day writes nothing", () => {
		const id = lesson("Tides");
		phoneDeletes(id, "a b");
		withDiskError("EIO", () => true, () => assert.equal(syncStore.passDay(day(0)), 0));
		assert.equal(fs.existsSync(daysFile), false);
	});
	it("a lesson that goes to the Trash later keeps all its days", () => {
		moveChatsToTrash([lesson("One")], "preserve-graph");
		for (let n = 0; n < 5; n++) syncStore.passDay(day(n));
		moveChatsToTrash([lesson("Two", "c")], "preserve-graph");
		assert.deepEqual(syncStore.listTrash().map((entry) => entry.daysLeft).sort(), [DAYS - 5, DAYS]);
		syncStore.passDay(day(5));
		assert.deepEqual(syncStore.listTrash().map((entry) => entry.daysLeft).sort(), [DAYS - 6, DAYS - 1]);
	});
	for (const [name, damage] of [["missing", () => fs.rmSync(daysFile)], ["damaged", () => fs.writeFileSync(daysFile, "{")], ["wrong", () => fs.writeFileSync(daysFile, JSON.stringify({ count: "9", countedOn: 4 }))]] as const) {
		it(`a ${name} file of the days: no version leaves the Trash too early, and each one leaves it later`, () => {
			const id = lesson("One");
			moveChatsToTrash([id], "preserve-graph");
			for (let n = 0; n < 5; n++) syncStore.passDay(day(n));
			moveChatsToTrash([lesson("Two", "c")], "preserve-graph");
			for (let n = 5; n < 8; n++) syncStore.passDay(day(n));
			const before = new Map(syncStore.listTrash().map((entry) => [entry.family, entry.daysLeft!]));
			damage();
			const now = quiet(() => syncStore.listTrash());
			assert.equal(now.length, 2);
			for (const entry of now) assert.ok(entry.daysLeft! >= before.get(entry.family)!);
			quiet(() => { for (let n = 0; n < DAYS; n++) syncStore.passDay(day(100 + n)); });
			assert.deepEqual(syncStore.listTrash(), []);
		});
	}
	/** A family file of the first form: the days are in its head. */
	function oldForm(id: string, daysLeft: number | null, countedOn: string | null): void {
		const [head, ...rest] = fs.readFileSync(familyFile(id), "utf8").split("\n");
		const saved = JSON.parse(head!) as { trash: { until?: number | null }[] };
		fs.writeFileSync(familyFile(id), [JSON.stringify({ ...saved, countedOn, trash: saved.trash.map(({ until: _until, ...entry }) => ({ ...entry, daysLeft })) }), ...rest].join("\n"));
	}
	it("the family files of the first form keep their days, and a stop between two of them changes nothing", () => {
		const start = () => {
			clean();
			const ids = [lesson("A", "a"), lesson("B", "b"), lesson("C", "c"), lesson("D", "d")] as const;
			moveChatsToTrash(ids, "preserve-graph");
			fs.rmSync(daysFile);
			oldForm(ids[0], 7, day(0)); // counted today
			oldForm(ids[1], 7, day(-1));
			oldForm(ids[2], null, null);
			oldForm(ids[3], 1, day(-3));
			return ids;
		};
		const left = () => Object.fromEntries(syncStore.listTrash().map((entry) => [entry.name, entry.daysLeft]));
		start();
		assert.deepEqual(left(), { A: 7, B: 7, C: null, D: 1 });
		for (let stops = 0, done = false; !done; stops++) {
			const ids = start();
			done = stopAfter(stops, () => syncStore.passDay(day(0)));
			quiet(() => syncStore.passDay(day(0)));
			assert.deepEqual(left(), { A: 7, B: 6, C: null }, `stop ${stops}`);
			assert.equal(family(ids[0]).trash.length, 1);
			syncStore.passDay(day(1));
			assert.deepEqual(left(), { A: 6, B: 5, C: null });
		}
	});
	it("a change of a family of the first form keeps its days", () => {
		const id = lesson("A", "a");
		moveChatsToTrash([id], "preserve-graph");
		oldForm(id, 7, new Date().toISOString().slice(0, 10));
		updateFamily(id, (mine) => ({ ...mine!, versions: [version([user("new")])] }));
		assert.deepEqual([syncStore.listTrash()[0]?.daysLeft, fs.readFileSync(familyFile(id), "utf8").split("\n")[0]!.includes("until")], [7, false]);
		phoneDeletes(id, "new");
		assert.deepEqual(syncStore.listTrash().map((entry) => entry.daysLeft).sort(), [7, null]);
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
	it("after an empty Trash, no file has a text of the lesson", () => {
		const secret = "unique-text-8c1f";
		const { id } = world();
		const mark = { carrier: "p1" };
		chatStore.saveMessages(id, [user("a", { content: secret }), user("b")]);
		jobStore.updateJob(jobStore.createJob({ kind: "research", chatId: id, toolCallId: "c", input: { q: secret } as never }).id, { status: "done", activity: secret });
		// The phone has another text for the same message, a side chat and a picture.
		updateFamily(id, (mine) => ({ ...mine!, versions: [{ ...mine!.versions[0]!, name: { value: secret, change: 1, by: "phone" } }], otherTexts: [{ ...mark, message: user("a", { content: secret }) }] }));
		const withText = () => (fs.readdirSync(root, { recursive: true }) as string[]).filter((name) => fs.statSync(path.join(root, name)).isFile() && fs.readFileSync(path.join(root, name), "utf8").includes(secret));
		moveChatsToTrash([id], "delete-nodes");
		assert.equal(withText().length, 2, "the family file and the job");
		assert.equal(syncStore.eraseFromTrash(), 0);
		assert.deepEqual(withText(), []);
	});
	it("the other texts of a version that stays also stay", () => {
		const { id } = world();
		const second = version([user("a"), user("z")]);
		updateFamily(id, (mine) => ({ ...mine!, versions: [...mine!.versions, second], otherTexts: ["a", "b", "z"].map((m) => ({ carrier: "p1", message: user(m, { content: `other ${m}` }) })) }));
		moveChatsToTrash([id], "delete-nodes");
		assert.equal(family(id).otherTexts.length, 3);
		syncStore.eraseFromTrash();
		assert.deepEqual(family(id).otherTexts.map(({ message }) => message.id), ["a", "z"]);
	});
	it("a damaged line of the Trash stops the erase of its lesson only, with an error, and no idea is lost", () => {
		const { id, other } = world();
		const second = updateFamily(id, (mine) => ({ ...mine!, versions: [...mine!.versions, version([user("a"), user("z")])] }));
		assert.equal(second.versions.length, 2);
		moveChatsToTrash(syncStore.lessonFinder()(id), "delete-nodes");
		moveChatsToTrash([other], "delete-nodes");
		// One version leaves the Trash. The other one still needs the idea "alone".
		const gone = { key: trashKey(family(id).trash.find((entry) => idsOf(entry.version) === "a z")!.version) };
		assert.equal(withDiskError("ENOSPC", (name, file) => name === "renameSync" && file.endsWith("nodes.jsonl"), () => syncStore.eraseFromTrash(new Map([[id, new Set([gone.key])], [other, new Set(syncStore.listTrash().filter((entry) => entry.family === other).map((entry) => entry.key))]]))) > 0, true);
		const good = fs.readFileSync(familyFile(id), "utf8");
		const [head, line, ...rest] = good.split("\n");
		fs.writeFileSync(familyFile(id), [head, `${line!.slice(0, -1)}!`, ...rest].join("\n"));
		assert.equal(quiet(() => syncStore.finishErasing()), 1);
		assert.deepEqual(inFiles(), ["alone", "shared"], "the ideas of the other lesson are gone");
		fs.writeFileSync(familyFile(id), good);
		assert.equal(syncStore.finishErasing(), 0);
		assert.deepEqual(inFiles(), ["alone", "shared"]);
	});
	it("a damaged lesson file stops the erase of its family", () => {
		const { id } = world();
		updateFamily(id, (mine) => ({ ...mine!, versions: [...mine!.versions, version([user("a"), user("z")])] }));
		const [first, copy] = syncStore.lessonFinder()(id) as [string, string];
		graphStore.appendNode(node("copy", [[id, "z"]]));
		moveChatsToTrash([copy], "delete-nodes");
		withDiskError("ENOSPC", (name, file) => name === "renameSync" && file.endsWith("nodes.jsonl"), () => syncStore.eraseFromTrash());
		const file = path.join(root, "chats", `${first}.json`);
		const good = fs.readFileSync(file);
		fs.writeFileSync(file, "{");
		assert.equal(quiet(() => syncStore.finishErasing()), 1);
		assert.equal(inFiles().length, 4);
		fs.writeFileSync(file, good);
		assert.equal(syncStore.finishErasing(), 0);
		assert.equal(inFiles().length, 3);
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
	it("after the learner removes the device, a lesson that its record blocked can arrive", async () => {
		strange(unknown, "p1");
		strange(unknown, "p2");
		const arrive = () => updateFamily(unknown, (mine) => mergeFamily(unknown, mine, { versions: [version([user("a"), user("b")])], deletes: [] }, { from: "phone", carrier: "p3", now: NOW }, () => []).family).versions.length;
		assert.equal(arrive(), 0);
		updateFamily(unknown, (mine) => ({ ...emptyTrash(mine!).family, deletes: mine!.deletes.map((record) => ({ ...record, heldIds: [] })) }));
		assert.equal(await syncStore.forgetDevice("p1"), 0);
		assert.deepEqual(family(unknown).deletes.map((record) => record.carrier), ["p2"]);
		await syncStore.forgetDevice("p2");
		assert.deepEqual(readFamily(unknown), { state: "missing" });
		assert.equal(arrive(), 1);
	});
	it("a record that moved a lesson stays, and the lesson stays in the Trash", async () => {
		const id = lesson("Tides");
		phoneDeletes(id, "a b");
		await syncStore.forgetDevice("p1");
		assert.deepEqual([family(id).deletes.length, family(id).trash.length], [1, 1]);
	});
	it("2,000 unknown lessons of the device: few reads, and the app answers other requests between them", async () => {
		const dir = path.join(root, "sync", "families");
		fs.mkdirSync(dir, { recursive: true });
		const record = (carrier: string) => ({ id: `d-${carrier}`, messageIds: ["a"], mode: "delete-nodes", cancelled: false, heldIds: [], carrier });
		for (let n = 0; n < 2000; n++) {
			const id = `chat_mv27rrra_${String(n).padStart(8, "0")}`;
			const deletes = (n % 10 === 0 ? ["p1", "p2"] : ["p1"]).map((carrier) => ({ ...record(carrier), family: id }));
			fs.writeFileSync(familyFile(id), `${JSON.stringify({ version: 1, id, deletes, trash: [], size: 0 })}\n`);
		}
		const saved = { readdirSync: fs.readdirSync, readFileSync: fs.readFileSync };
		const reads = { readdirSync: 0, readFileSync: 0 };
		for (const name of ["readdirSync", "readFileSync"] as const) (fs as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => { reads[name]++; return (saved[name] as (...all: unknown[]) => unknown)(...args); };
		syncBuiltinESMExports();
		let answers = 0;
		const other = setInterval(() => void answers++, 0);
		try {
			assert.equal(await syncStore.forgetDevice("p1"), 0);
		} finally {
			clearInterval(other);
			Object.assign(fs, saved);
			syncBuiltinESMExports();
		}
		assert.equal(fs.readdirSync(dir).length, 200);
		assert.ok(reads.readdirSync <= 3, `${reads.readdirSync} reads of a folder`);
		assert.ok(reads.readFileSync <= 200, `${reads.readFileSync} complete files`);
		assert.ok(answers >= 10, `${answers} answers`);
		assert.deepEqual(strangeFamilies().flatMap((f) => f.deletes.map((d) => d.carrier)), Array(200).fill("p2"));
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
	it("a side chat that the merge copies into many versions: the family stays in its limit", () => {
		const id = lesson("Tides");
		const limit = 200_000;
		updateFamily(id, (mine) => ({ ...mine!, versions: Array.from({ length: 10 }, (_, n) => version([user("a"), user(`v${n}`)])) }));
		const side = { ...thread("s1", "a", ["x".repeat(50_000)]), carrier: "p" };
		const before = JSON.stringify(family(id)).length;
		const answer = syncStore.receiveFamily(id, { versions: [version([user("a"), user("new")], { sideChats: [side] as never })], deletes: [] }, { from: "phone", carrier: "p", now: NOW }, limit);
		assert.equal(answer.tooLarge, 1);
		assert.ok(JSON.stringify(family(id)).length <= Math.max(limit, before));
		assert.equal(family(id).versions.length, 10, "the lessons of the learner stay");
	});
	it("counts all that the merge added, also in the lessons of the learner", () => {
		const id = lesson("Tides");
		updateFamily(id, (mine) => ({ ...mine!, versions: [...mine!.versions, version([user("a"), user("q")])] }));
		const before = JSON.stringify(family(id)).length;
		const side = thread("s1", "a", ["x".repeat(50_000)]);
		syncStore.receiveFamily(id, { versions: [version([user("a"), user("b"), user("c", { content: "y".repeat(9_000) })], { sideChats: [side] })], deletes: [] }, { from: "phone", carrier: "p", now: NOW });
		const growth = JSON.stringify(family(id)).length - before;
		assert.ok(growth > 59_000);
		assert.ok(Math.abs(receivedTotals(NOW).totalBytes - growth) < growth / 50, `${receivedTotals(NOW).totalBytes} of ${growth}`);
	});
	it("damaged numbers start again from 0", () => {
		countReceived(null, { ...mine, versions: [{ ...version([user("z")]), carrier: "p" }] }, NOW);
		fs.writeFileSync(path.join(root, "sync", "received.json"), "{");
		assert.deepEqual(quiet(() => receivedTotals(NOW)), { dayBytes: 0, totalBytes: 0, totalLessons: 0 });
	});
});
