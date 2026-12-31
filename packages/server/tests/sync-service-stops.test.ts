/** The server stops after each change of a file during a lesson request, starts again, and the phone repeats the request (ADR 0005, S4). */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import type { Worker } from "node:worker_threads";
import { after, beforeEach, describe, it } from "node:test";
import { newFamily, type SyncFamily, type SyncVersion } from "@orbitutor/core/sync/index";
import { DAY_MS, thread, user, version } from "./helpers/sync-records.ts";
import { stopAfter, withoutDiskSync } from "./helpers/sync-disk.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-stops-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
const { body, diskOf, familyOf, L, manifest, PHONE, png, post, putImage, record, teach, wipe } = await import("./helpers/sync-service.ts");
const { stores } = await import("../src/server/stores.ts");
const { moveChatsToTrash, startTrash } = await import("../src/server/trash.ts");
const { addPracticeLines, finishPractice, saveMark } = await import("../src/server/sync/practice-marks.ts");
const { endWork, runWork } = await import("../src/server/sync/run-work.ts");
const { WORK } = await import("../src/server/sync/work.ts");
const { readyFolder } = await import("../src/store/sync-commit.ts");
const { writeLessonFolders } = await import("../src/store/source-organization.ts");
const { removePicture } = await import("../src/store/sync-pictures.ts");
const { jobStore, practiceReviewStore, syncStore } = stores;

withoutDiskSync();
beforeEach(() => wipe(root));
after(() => {
	endWork();
	fs.rmSync(root, { recursive: true, force: true });
});

const T0 = Date.now() - 40 * DAY_MS;
const tree = { nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }], edges: [], version: 1 } as never;
const save = (...versions: SyncVersion[]) => syncStore.updateFamily(L, () => newFamily(L, versions));
const idsIn = (family: SyncFamily): Set<string> => new Set([...family.versions, ...family.trash.map((entry) => entry.version)].flatMap((item) => item.messages.map((message) => message.id)));
/** The state without the times of the request. */
const stateOf = (family: SyncFamily) => JSON.stringify({ ...family, trash: family.trash.map(({ version: item }) => item.messages.map((message) => message.id)) }, (key, value) => (key === "change" ? 0 : value));

const receive = (request: object) => WORK.receive({ family: L, body: new TextEncoder().encode(JSON.stringify(request)), carrier: PHONE, now: Date.now(), folder: readyFolder() });
function prepare(request: object) {
	const prepared = receive(request);
	assert.ok(prepared.state === "ready");
	return prepared;
}

const one = png(1);
const withPicture = () => {
	const sent = body(version([user("a"), user("b")])) as { versions: { messages: object[] }[] };
	sent.versions[0]!.messages[1] = { ...user("b"), content: [{ type: "image", mimeType: "image/png", sha256: one.id }] };
	return sent;
};
const folder = { value: "folder_0b7a2c4e-1111-4222-8333-944445555666", change: 5, by: "phone" as const };
const CASES: Record<string, { before?: () => void; request: () => object; mine: string[]; picture?: true }> = {
	"a new lesson with a picture": { request: withPicture, mine: [], picture: true },
	"a longer version": { before: () => save(version([teach("a", "a", T0)], { tree })), request: () => body(version([teach("a", "a", T0), teach("b", "b", T0 + 1000)])), mine: ["a"] },
	"a fork with a folder": { before: () => save(version([user("a"), user("mine")])), request: () => body(version([user("a"), user("x1"), user("x2")], { folder, sideChats: [thread("s1", "a", ["text"])] })), mine: ["a", "mine"] },
	"a delete record with another version, and jobs of the deleted one": {
		before: () => {
			save(version([user("a"), user("mine")]), version([user("a"), user("k1"), user("k2")]));
			for (const chatId of syncStore.lessonFinder()(L)) jobStore.updateJob(jobStore.createJob({ kind: "research", chatId, toolCallId: `t-${chatId}` }).id, { status: "done" });
		},
		request: () => body(version([user("a"), user("k1"), user("k2"), user("k3")]), [record("d1", ["mine"])]),
		mine: ["a", "mine", "k1", "k2"],
	},
};

describe("a stop of the server during a lesson request", () => {
	for (const [name, { before, request, mine, picture }] of Object.entries(CASES)) {
		for (const half of [false, true]) {
			it(`${name}${half ? ", with half of the last write" : ""}: nothing is lost, and the repeated request ends the same`, async () => {
				const start = async () => {
					wipe(root);
					before?.();
					if (picture) assert.equal((await putImage(one.id, one.bytes)).status, 200);
				};
				await start();
				const good = await post(L, request());
				assert.equal(good.status, 200, JSON.stringify(good.json));
				const wanted = stateOf(familyOf());
				const ledger = practiceReviewStore.readEvents().filter((event) => event.type !== "backfill").length;

				let stops = 0;
				for (let steps = 0; ; steps++) {
					await start();
					const now = Date.now();
					const prepared = WORK.receive({ family: L, body: new TextEncoder().encode(JSON.stringify(request())), carrier: PHONE, now, folder: readyFolder() });
					assert.ok(prepared.state === "ready");
					const isDone = stopAfter(steps, () => {
						syncStore.commitLesson(prepared.write, prepared.growth, now);
						for (const id of prepared.pictures) removePicture(id);
					}, half);
					// Before the repair, each read has all messages of the learner.
					if (mine.length > 0) for (const id of mine) assert.ok(idsIn(familyOf()).has(id), `stop ${steps}: ${id} is lost`);
					startTrash()();
					if (mine.length > 0) for (const id of mine) assert.ok(idsIn(familyOf()).has(id), `stop ${steps}, after the start: ${id} is lost`);
					let again = await post(L, request());
					// The picture is not here any more, and the lesson has it: no list. A stop between the two keeps it.
					assert.equal(again.status, 200, `stop ${steps}: ${JSON.stringify(again.json)}`);
					again = await post(L, request());
					assert.deepEqual([again.json.hash, again.json.nameHash, stateOf(familyOf())], [good.json.hash, good.json.nameHash, wanted], `stop ${steps}`);
					assert.equal(practiceReviewStore.readEvents().filter((event) => event.type !== "backfill").length, ledger, `stop ${steps}`);
					assert.deepEqual((await manifest()).json.families.map((item: { hash: string }) => item.hash), [good.json.hash]);
					assert.ok(!Object.keys(diskOf(root)).some((file) => file.endsWith(".tmp")), `stop ${steps}: ${Object.keys(diskOf(root))}`);
					if (isDone) break;
					stops++;
				}
				assert.ok(stops >= 2, `${stops} stops`);
			});
		}
	}
	it("each ready file is on the disk before it gets its name", () => {
		const { before, request } = CASES["a delete record with another version, and jobs of the deleted one"]!;
		before!();
		const synced: number[] = [];
		const { fsyncSync } = fs;
		fs.fsyncSync = (fd) => void synced.push(fs.fstatSync(fd).ino);
		syncBuiltinESMExports();
		try {
			const prepared = prepare(request());
			const ready = [prepared.write.pending, prepared.write.last, ...prepared.write.records.map((item) => item.file)].flatMap((file) => (file && "ready" in file ? [fs.statSync(file.ready).ino] : []));
			assert.ok(ready.length >= 3, `${ready.length} files`);
			assert.deepEqual(ready.filter((ino) => !synced.includes(ino)), []);
		} finally {
			fs.fsyncSync = fsyncSync;
			syncBuiltinESMExports();
		}
	});
	it("a lesson with a stopped write waits for its end, and then the request works", async () => {
		save(version([user("a"), user("mine")]));
		const first = prepare(body(version([user("a"), user("x1")]), [record("d1", ["zz"])]));
		const families = path.join(root, "sync", "families");
		const waits = () => fs.existsSync(families) && fs.readdirSync(families).some((file) => fs.readFileSync(path.join(families, file), "utf8").includes('"pending"'));
		for (let steps = 1; !waits(); steps++) stopAfter(steps, () => void syncStore.commitLesson(first.write, first.growth, Date.now()));
		assert.equal(receive(body(version([user("a"), user("x2")]))).state, "pending");
		assert.equal((await post(L, body(version([user("a"), user("x2")])))).status, 200);
		assert.deepEqual([...idsIn(familyOf())].sort(), ["a", "mine", "x1", "x2"]);
	});
	it("a stop before the practice results: the next start writes them, with no second request", async () => {
		const { before, request } = CASES["a longer version"]!;
		before!();
		// The worker stops when it gets the second work, so its answer never comes: the same as a stop after the save.
		const { worker } = (await runWork("hashFamily", { family: L }), (globalThis as unknown as { __lhSyncWork: { worker: Worker } }).__lhSyncWork);
		const works: string[] = [];
		const { postMessage } = worker;
		worker.postMessage = (work: { name: string }) => {
			works.push(work.name);
			if (work.name === "checkFamily") void worker.terminate();
			else postMessage.call(worker, work);
		};
		assert.ok((await post(L, request())).status >= 500);
		assert.deepEqual(works, ["receive", "checkFamily"]);
		const completed = () => practiceReviewStore.readEvents().filter((event) => event.type === "completed").map((event) => [event.stepId, event.device]);
		assert.deepEqual([completed(), [...idsIn(familyOf())]], [[], ["a", "b"]]);
		await finishPractice();
		await finishPractice();
		assert.deepEqual([completed(), fs.readdirSync(path.join(root, "sync", "practice"))], [[["a", PHONE]], []]);
	});
	const marks = () => fs.existsSync(path.join(root, "sync", "practice")) ? fs.readdirSync(path.join(root, "sync", "practice")) : [];
	const completed = () => practiceReviewStore.readEvents().filter((event) => event.type === "completed").map((event) => event.stepId);
	/** The lesson is saved, and the server stopped before its practice results. */
	function saveWithNoResults(): void {
		const { before, request } = CASES["a longer version"]!;
		before!();
		saveMark({ family: L, carrier: PHONE, now: Date.now() });
		const prepared = prepare(request());
		assert.ok(syncStore.commitLesson(prepared.write, prepared.growth, Date.now()));
	}
	it("a request that changed nothing leaves no mark, and one that changed a part leaves its mark", async () => {
		save(version([user("a")]));
		const totals = path.join(root, "sync", "received.json");
		fs.rmSync(totals, { force: true });
		fs.mkdirSync(totals, { recursive: true });
		for (let i = 0; i < 3; i++) assert.ok((await post(L, body(version([user("a"), user(`q${i}`)])))).status >= 500);
		assert.deepEqual([marks(), [...idsIn(familyOf())]], [[], ["a"]]);
		fs.rmdirSync(totals);
		wipe(root);
		save(version([user("a"), user("mine")]));
		// The family file is written before the folder of the lessons refuses the first lesson file.
		fs.chmodSync(path.join(root, "chats"), 0o555);
		try {
			assert.ok((await post(L, body(version([teach("t", "a", T0), user("x")], { tree })))).status >= 500);
		} finally {
			fs.chmodSync(path.join(root, "chats"), 0o755);
		}
		assert.equal(marks().length, 1);
	});
	it("the timer of the app writes the missing results", async () => {
		saveWithNoResults();
		const timers: (() => void)[] = [];
		const real = globalThis.setTimeout;
		globalThis.setTimeout = ((work: () => void) => (timers.push(work), { unref() {} })) as never;
		const stop = startTrash();
		globalThis.setTimeout = real;
		try {
			assert.deepEqual([timers.length, completed()], [1, []]);
			timers[0]!();
			for (let i = 0; i < 100 && marks().length > 0; i++) await new Promise((resolve) => setTimeout(resolve, 50));
			assert.deepEqual([completed(), marks()], [["a"], []]);
		} finally {
			stop();
		}
	});
	it("a ledger that cannot be read stops nothing, and the mark stays", async (t) => {
		saveWithNoResults();
		const ledger = path.join(root, "practice", "reviews.jsonl");
		fs.rmSync(ledger, { force: true });
		fs.mkdirSync(ledger, { recursive: true });
		t.mock.method(console, "error", () => undefined);
		await finishPractice();
		assert.equal(marks().length, 1);
		fs.rmdirSync(ledger);
	});
	it("the clean-up removes the half files that a stop left beside the marks, and no mark", () => {
		saveWithNoResults();
		const [mark] = marks();
		fs.writeFileSync(path.join(root, "sync", "practice", `${mark}.tmp-0b7a2c4e-1111-4222-8333-944445555666`), "{");
		syncStore.cleanFolders();
		assert.deepEqual(marks(), [mark]);
	});
	it("a version that goes to the Trash before its results keeps one mark, and a restore completes it", async () => {
		saveWithNoResults();
		moveChatsToTrash([L], "preserve-graph");
		await finishPractice();
		assert.deepEqual([completed(), marks().length], [[], 1]);
		for (const id of ["n1", "n2"]) assert.equal((await post(L, body(version([user(id)])))).status, 200);
		assert.deepEqual([completed(), marks().length], [[], 1], "more requests add no second mark");
		const [entry] = syncStore.listTrash();
		assert.equal(syncStore.restoreFromTrash(new Map([[L, new Set([entry!.key])]])), 0);
		await finishPractice();
		assert.deepEqual([completed(), marks()], [["a"], []]);
	});
	it("the timer and a request can end the same mark, and no one removes a newer mark", async () => {
		saveWithNoResults();
		moveChatsToTrash([L], "preserve-graph");
		const file = path.join(root, "sync", "practice", marks()[0]!);
		const { now } = JSON.parse(fs.readFileSync(file, "utf8")) as { now: number };
		const input = { family: L, carrier: PHONE, now, newIds: [] };
		await Promise.all([addPracticeLines(input, file), addPracticeLines(input, file)]);
		assert.equal(marks().length, 1);
		const [entry] = syncStore.listTrash();
		syncStore.restoreFromTrash(new Map([[L, new Set([entry!.key])]]));
		const waiting = path.join(root, "sync", "practice", marks()[0]!);
		await addPracticeLines({ ...input, now: now - 1 }, waiting);
		assert.equal(marks().length, 1, "the mark is newer than this read");
		await addPracticeLines(input, waiting);
		assert.deepEqual(marks(), []);
	});
	it("a version that leaves the Trash for ever takes its mark with it", async () => {
		saveWithNoResults();
		moveChatsToTrash([L], "preserve-graph");
		await finishPractice();
		assert.equal(marks().length, 1);
		assert.equal(syncStore.eraseFromTrash(), 0);
		await finishPractice();
		assert.deepEqual([completed(), marks()], [[], []]);
	});
	it("a stop before the practice results: the repeated request writes them", async () => {
		const { before, request } = CASES["a longer version"]!;
		before!();
		const now = Date.now();
		const prepared = WORK.receive({ family: L, body: new TextEncoder().encode(JSON.stringify(request())), carrier: PHONE, now, folder: readyFolder() });
		assert.ok(prepared.state === "ready" && syncStore.commitLesson(prepared.write, prepared.growth, now));
		assert.equal((await post(L, request())).status, 200);
		assert.deepEqual(practiceReviewStore.readEvents().filter((event) => event.type === "completed").map((event) => event.stepId), ["a"]);
	});
	it("the learner continues the lesson between the preparation and the save: the sync reads it again", async () => {
		save(version([user("a")]));
		const now = Date.now();
		const prepared = WORK.receive({ family: L, body: new TextEncoder().encode(JSON.stringify(body(version([user("a"), user("theirs")])))), carrier: PHONE, now, folder: readyFolder() });
		assert.ok(prepared.state === "ready");
		save(version([user("a"), user("mine")]));
		assert.equal(syncStore.commitLesson(prepared.write, prepared.growth, now), false);
		assert.deepEqual([...idsIn(familyOf())], ["a", "mine"]);
		assert.equal((await post(L, body(version([user("a"), user("theirs")])))).status, 200);
		assert.deepEqual([...idsIn(familyOf())].sort(), ["a", "mine", "theirs"]);
	});
	it("the learner moves the lesson to a folder between the preparation and the save: the folder stays", async () => {
		save(version([user("a"), user("b")]));
		const later = { value: folder.value, change: Date.now(), by: "computer" as const };
		const request = () => body(version([user("a"), user("b"), user("c")], { folder: { ...folder, value: null } }));
		const now = Date.now();
		const prepared = WORK.receive({ family: L, body: new TextEncoder().encode(JSON.stringify(request())), carrier: PHONE, now, folder: readyFolder() });
		assert.ok(prepared.state === "ready");
		writeLessonFolders(new Map([[L, later]]), now);
		assert.equal(syncStore.commitLesson(prepared.write, prepared.growth, now), false);
		assert.equal((await post(L, request())).status, 200);
		assert.deepEqual([idsIn(familyOf()).size, familyOf().versions[0]!.folder.value], [3, folder.value]);
	});
	it("one changed file of several stops the save before its first write", () => {
		const { before, request } = CASES["a delete record with another version, and jobs of the deleted one"]!;
		before!();
		const now = Date.now();
		const prepared = WORK.receive({ family: L, body: new TextEncoder().encode(JSON.stringify(request())), carrier: PHONE, now, folder: readyFolder() });
		assert.ok(prepared.state === "ready");
		const copy = path.join(root, "chats", `${syncStore.lessonFinder()(L).find((id) => id !== L)!}.json`);
		fs.writeFileSync(copy, `${fs.readFileSync(copy, "utf8")} `);
		const disk = diskOf(root);
		assert.equal(syncStore.commitLesson(prepared.write, prepared.growth, now), false);
		assert.deepEqual(diskOf(root), disk);
	});
	it("ready files that a clean-up removed change nothing", () => {
		save(version([user("a")]));
		const prepared = WORK.receive({ family: L, body: new TextEncoder().encode(JSON.stringify(body(version([user("a"), user("b")])))), carrier: PHONE, now: Date.now(), folder: readyFolder() });
		assert.ok(prepared.state === "ready");
		const disk = diskOf(path.join(root, "chats"));
		const ready = path.join(root, "sync", "ready");
		const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
		for (const name of fs.readdirSync(ready)) fs.utimesSync(path.join(ready, name), old, old);
		syncStore.cleanFolders();
		assert.deepEqual(fs.readdirSync(ready), []);
		assert.equal(syncStore.commitLesson(prepared.write, prepared.growth, Date.now()), false);
		assert.deepEqual(diskOf(path.join(root, "chats")), disk);
	});
});
