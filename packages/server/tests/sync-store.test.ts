/**
 * The families of the lessons in real files (ADR 0005, S2): each field, each
 * state of a read, ids, faults of the disk, and a stop after each change.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ChatRecord } from "@orbitutor/core/contracts";
import { continueVersion, deleteVersion, mergeFamily, moveVersion, newFamily, recordsOf, renameVersion, restoreVersion, startTrashDays, trashKey, type MergedVersion, type SyncFamily, type SyncVersion } from "@orbitutor/core/sync/index";
import { clock, DAY_MS, extraction, goldenLessons, idsOf, iso, NOW, sent, thread, turn, user, version } from "./helpers/sync-records.ts";
import { stopAfter, withDiskError, withoutDiskSync } from "./helpers/sync-disk.ts";

withoutDiskSync();

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-store-"));
process.env.LH_DATA_DIR = root;
const { PATHS, SOURCE_ORGANIZATION_FILE } = await import("#server/config.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { readFamily, recordIdsOf, SyncStoreError } = await import("../src/store/sync-load.ts");
const { recoverFamilies, updateFamily } = await import("../src/store/sync-records.ts");
const { sourceOrganizationStore } = await import("../src/store/source-organization.ts");
const { listTrash } = await import("../src/store/sync-trash.ts");
const { countGrowth, growthOf } = await import("../src/store/sync-received.ts");
const { addRemoved } = await import("../src/store/sync-removed.ts");

const clean = () => { for (const name of fs.readdirSync(root)) fs.rmSync(path.join(root, name), { recursive: true, force: true }); };
beforeEach(clean);
after(() => fs.rmSync(root, { recursive: true, force: true }));

const L = "chat_mv27rrra_feff23b6";
const PHONE = "phone-1";
const chatFile = (id: string) => path.join(PATHS.chats, `${id}.json`);
const familyFile = (id: string) => path.join(root, "sync", "families", `${id}.jsonl`);
const messages = (ids: string) => ids.split(" ").map((id) => user(id));
const readRaw = (id: string) => JSON.parse(fs.readFileSync(chatFile(id), "utf8")) as ChatRecord & Record<string, unknown>;

/** A lesson as an older app saved it, with settings and an unknown field. */
function oldLesson(id: string, ids: string, extra: object = {}): void {
	fs.mkdirSync(PATHS.chats, { recursive: true });
	fs.writeFileSync(chatFile(id), JSON.stringify({ id, title: "Tides", createdAt: iso(NOW - DAY_MS), updatedAt: iso(NOW - 1000), messages: messages(ids), settings: { thinkingLevel: "high" }, unknownField: { a: 1 }, version: 2, ...extra }));
}
function family(id = L): SyncFamily {
	const read = readFamily(id);
	assert.equal(read.state, "ok");
	return (read as { family: SyncFamily }).family;
}
const receive = (versions: SyncVersion[], deletes: Parameters<typeof mergeFamily>[2]["deletes"] = [], carrier = PHONE) =>
	updateFamily(L, (mine) => mergeFamily(L, mine, { versions, deletes }, { from: "phone", carrier, now: NOW }, () => []).family);
/** All texts that the learner can still get: in the lessons, or in the Trash. */
const textsOf = ({ versions, trash }: SyncFamily): string[] => [...versions, ...trash.map((entry) => entry.version)].map(idsOf).sort();

describe("a lesson of an older app", () => {
	it("reads as a family, and the read changes no file", () => {
		oldLesson(L, "a b");
		const before = fs.readFileSync(chatFile(L));
		const { versions, trash, deletes } = family();
		assert.deepEqual([versions.map(idsOf), trash, deletes], [["a b"], [], []]);
		assert.deepEqual(versions[0]!.name, { value: "Tides", change: 0, by: "computer" });
		assert.deepEqual(fs.readFileSync(chatFile(L)), before);
		assert.equal(fs.existsSync(path.join(root, "sync")), false);
	});
	it("keeps its bytes when an update changes nothing", () => {
		oldLesson(L, "a b");
		const before = fs.readFileSync(chatFile(L));
		updateFamily(L, (mine) => mine!);
		receive([version(messages("a"))]);
		assert.deepEqual(fs.readFileSync(chatFile(L)), before);
	});
	it("opens each golden lesson, and a save of all its versions gives the same record", () => {
		fs.mkdirSync(PATHS.chats, { recursive: true });
		for (const lesson of goldenLessons()) {
			fs.writeFileSync(chatFile(lesson.id), JSON.stringify(lesson));
			const known = chatStore.getChat(lesson.id)!;
			updateFamily(lesson.id, (mine) => ({ ...mine!, versions: mine!.versions.map((v) => ({ ...v, folder: { ...v.folder } })) }));
			assert.deepEqual(chatStore.getChat(lesson.id), known);
		}
	});
	it("keeps the settings, the unknown field and `updatedAt` when a phone continues it", () => {
		oldLesson(L, "a b");
		const longer = version(messages("a b c"), { name: { value: "Tides", change: 0, by: "computer" }, updatedAt: iso(NOW) });
		receive([longer]);
		const raw = readRaw(L);
		assert.deepEqual([raw.settings, raw.unknownField, raw.messages.map((m) => m.id)], [{ thinkingLevel: "high" }, { a: 1 }, ["a", "b", "c"]]);
		assert.equal(raw.updatedAt, iso(NOW));
	});
});

describe("each field stays the same after a save and a load", () => {
	it("a version of a phone with its marks, a second version, the Trash and the delete records", () => {
		oldLesson(L, "a b");
		const mark = { carrier: PHONE, relayed: true as const };
		const foreign = version(messages("a x y"), {
			...mark,
			name: { value: "From the phone", change: NOW, by: "phone" },
			turns: [{ ...turn("t1", "x"), ...mark }] as unknown as SyncVersion["turns"],
			extractions: [{ ...extraction(5), carrier: PHONE }] as SyncVersion["extractions"],
			sideChats: [{ ...thread("s1", "x", ["q1", "q2"]), ...mark }].map((chat) => ({ ...chat, messages: chat.messages.map((m, i) => (i === 0 ? { ...m, carrier: PHONE } : m)) })),
			imageSnapshots: { m_img: { mimeType: "image/png", data: "AA==", carrier: PHONE } as never },
		});
		const wanted = updateFamily(L, (mine) => {
			const next = mergeFamily(L, mine, { versions: [], deletes: [] }, { from: "phone", carrier: PHONE, now: NOW }, () => []).family;
			const gone = deleteVersion({ ...next, versions: [...next.versions, foreign] }, foreign, "delete-nodes", "d1", clock());
			const back = restoreVersion(gone, gone.trash[0]!.version, clock());
			const second = version(messages("a z"), mark);
			return {
				...deleteVersion({ ...back, versions: [...back.versions, second] }, second, "preserve-graph", "d2", clock()),
				otherTexts: [{ carrier: PHONE, message: user("a", { content: "other" }) }],
			};
		});
		const withFlags: SyncFamily = { ...wanted, deletes: wanted.deletes.map((record) => ({ ...record, carrier: "p2", relayed: true, applied: true, keepsRest: true })) };
		updateFamily(L, () => withFlags);
		assert.deepEqual(family(), sent(withFlags));
		assert.equal(family().versions.length, 2);
		assert.deepEqual(family().deletes.map(({ heldIds }) => heldIds), wanted.deletes.map(({ heldIds }) => heldIds));
		assert.ok(wanted.deletes.every((record) => record.heldIds.length > 0));
	});
	it("each field of a version, in the lessons, in the Trash and after a restore", () => {
		const mark = { carrier: PHONE, relayed: true as const };
		// `Required`: a new field of a version gives a type error here.
		const { waits: _waits, ...full }: Required<MergedVersion> = {
			messages: messages("a b"), name: { value: "Full", change: NOW, by: "phone" }, folder: { value: null, change: NOW, by: "phone" }, createdAt: iso(NOW - DAY_MS), updatedAt: iso(NOW),
			kind: "practice", practiceSource: { lessonChatId: "chat_source", stepIds: ["s1", "s2"], maxProblems: 3 } as never,
			tree: { nodes: [{ id: "s1", title: "S", summary: "Sum" }], edges: [], version: 1 } as never,
			turns: [{ ...turn("t1", "b"), ...mark }] as never, extractions: [{ ...extraction(5), ...mark }] as never, sideChats: [{ ...thread("s1", "b", ["q"]), ...mark }] as never,
			imageSnapshots: { ["a".repeat(64)]: { mimeType: "image/png", data: "AA==", ...mark } } as never, ...mark, waits: true, // the next test has it: only a version of the learner can wait
		};
		updateFamily(L, () => newFamily(L, [full]));
		assert.deepEqual(family().versions, [sent(full)]);
		updateFamily(L, (mine) => deleteVersion(mine!, mine!.versions[0]!, "preserve-graph", "d", clock()));
		assert.deepEqual(family().trash[0]!.version, sent(full));
		updateFamily(L, (mine) => restoreVersion(mine!, mine!.trash[0]!.version, clock()));
		const { name: _name, folder: _folder, carrier: _carrier, relayed: _relayed, updatedAt: _updatedAt, ...rest } = sent(full);
		const { name, folder: _f, carrier: _c, relayed: _r, updatedAt: _u, ...now } = family().versions[0]!;
		assert.deepEqual([name.value, now], ["Full", rest]);
	});
	it("a version of the learner that waits: in the lessons, in the Trash, after a restore, and until the learner continues it", () => {
		const waiting: MergedVersion = { ...version(messages("a b")), waits: true };
		const waits = (one?: MergedVersion) => one?.waits;
		updateFamily(L, () => newFamily(L, [waiting]));
		assert.equal(waits(family().versions[0]), true);
		updateFamily(L, (mine) => deleteVersion(mine!, mine!.versions[0]!, "preserve-graph", "d", clock()));
		assert.equal(waits(family().trash[0]!.version), true);
		updateFamily(L, (mine) => restoreVersion(mine!, mine!.trash[0]!.version, clock()));
		assert.equal(waits(family().versions[0]), true);
		chatStore.saveMessages(L, messages("a b c"));
		assert.equal(waits(family().versions[0]), undefined);
	});
	it("a mark counts only for the last message that it has", () => {
		receive([version(messages("a b"))]);
		const raw = readRaw(L);
		// An older app replaced the last message, and the number of the messages is the same.
		fs.writeFileSync(chatFile(L), JSON.stringify({ ...raw, messages: messages("a c") }));
		assert.equal(family().versions[0]!.carrier, undefined);
		fs.writeFileSync(chatFile(L), JSON.stringify(raw));
		assert.equal(family().versions[0]!.carrier, PHONE);
	});
	it("only the learner can read the files of the sync", { skip: process.platform === "win32" }, () => {
		oldLesson(L, "a b");
		receive([version(messages("a x"))]);
		updateFamily(L, (mine) => deleteVersion(mine!, mine!.versions[0]!, "preserve-graph", "d", clock()));
		countGrowth(growthOf(null, family()), NOW);
		addRemoved(["n"]);
		const sync = path.join(root, "sync");
		const files = fs.readdirSync(sync, { recursive: true, withFileTypes: true });
		assert.deepEqual(files.filter((file) => file.isFile()).map((file) => file.name).sort(), [`${L}.jsonl`, "days.json", "received.json", "removed.json"]);
		for (const file of files) assert.equal(fs.statSync(path.join(file.parentPath, file.name)).mode & 0o777, file.isFile() ? 0o600 : 0o700, file.name);
		assert.equal(fs.statSync(sync).mode & 0o777, 0o700);
	});
	it("a record of an unknown lesson has a family file and no lesson file", () => {
		receive([], [{ id: "d", family: L, messageIds: ["a"], mode: "delete-nodes", cancelled: false }]);
		assert.equal(fs.existsSync(chatFile(L)), false);
		assert.deepEqual(family().deletes.map(({ id, heldIds, carrier }) => ({ id, heldIds, carrier })), [{ id: "d", heldIds: [], carrier: PHONE }]);
	});
	it("a family with nothing has no file", () => {
		receive([], [{ id: "d", family: L, messageIds: ["a"], mode: "delete-nodes", cancelled: false }]);
		updateFamily(L, () => newFamily(L));
		assert.deepEqual([fs.existsSync(familyFile(L)), readFamily(L)], [false, { state: "missing" }]);
	});
	it("the mark ends when the learner continues the lesson, and stays after a rename of another field", () => {
		receive([version(messages("a b"))]);
		assert.equal(family().versions[0]!.carrier, PHONE);
		chatStore.saveSettings(L, { thinkingLevel: "low" });
		assert.equal(family().versions[0]!.carrier, PHONE);
		chatStore.saveMessages(L, messages("a b c"));
		assert.equal(family().versions[0]!.carrier, undefined);
	});
	it("a rename and a move by the learner get a number and end the mark", () => {
		receive([version(messages("a b"))]);
		const start = Date.now();
		chatStore.renameChat(L, "My name");
		const [named] = family().versions;
		assert.deepEqual([named!.name.value, named!.name.by, named!.name.change >= start, named!.carrier], ["My name", "computer", true, undefined]);
		updateFamily(L, () => newFamily(L));
		receive([version(messages("a b"))]);
		sourceOrganizationStore.write({ version: 1, folders: [{ id: "f", name: "F", parentId: null, createdAt: iso(NOW) }], placements: { [L]: { folderId: "f" } } });
		const [moved] = family().versions;
		assert.deepEqual([moved!.folder.value, moved!.folder.by, moved!.folder.change >= start, moved!.carrier], ["f", "computer", true, undefined]);
	});
	it("a rename by an older app wins over the saved number", () => {
		receive([version(messages("a b"), { name: { value: "Phone name", change: NOW, by: "phone" } })]);
		fs.writeFileSync(chatFile(L), JSON.stringify({ ...readRaw(L), title: "Old app name" }));
		assert.deepEqual(family().versions[0]!.name, { value: "Old app name", change: NOW + 1, by: "computer" });
	});
	it("the lessons and the lists show no mark", () => {
		receive([version(messages("a b"))]);
		assert.doesNotMatch(JSON.stringify(chatStore.listChats()), /phone-1|"sync"/);
	});
});

describe("the ids of the records", () => {
	const two = () => receive([version(messages("a x"))]);
	it("a second version gets a copy, and its settings stay with the first one", () => {
		oldLesson(L, "a b");
		two();
		const ids = recordIdsOf(L);
		assert.equal(ids.length, 2);
		assert.equal(ids[0], L);
		assert.match(ids[1]!, /^fork_/);
		assert.deepEqual([chatStore.getLesson(ids[1]!)?.conflictOf, readRaw(ids[1]!).settings, readRaw(L).settings], [L, undefined, { thinkingLevel: "high" }]);
	});
	it("after the delete of the first version, the copy keeps its text, its settings, its folder and its jobs", () => {
		oldLesson(L, "a b");
		two();
		const [first, copy] = recordIdsOf(L) as [string, string];
		chatStore.saveSettings(copy, { thinkingLevel: "low" });
		sourceOrganizationStore.write({ version: 1, folders: [{ id: "f", name: "F", parentId: null, createdAt: iso(NOW) }], placements: { [copy]: { folderId: "f" } } });
		const [jobOfFirst, jobOfCopy] = [first, copy].map((chatId) => jobStore.createJob({ kind: "research", chatId, toolCallId: "c" }).id);
		updateFamily(L, (mine) => deleteVersion(mine!, mine!.versions.find((v) => idsOf(v) === "a b")!, "preserve-graph", "d", clock()));
		const [kept] = recordsOf(family());
		assert.deepEqual([recordIdsOf(L), idsOf(kept!.version)], [[kept!.recordId], "a x"]);
		assert.deepEqual([readRaw(kept!.recordId).settings, sourceOrganizationStore.read().placements], [{ thinkingLevel: "low" }, { [kept!.recordId]: { folderId: "f" } }]);
		assert.deepEqual(jobStore.listJobs(kept!.recordId).map((job) => job.id), [jobOfCopy]);
		updateFamily(L, (mine) => restoreVersion(mine!, mine!.trash[0]!.version, clock()));
		const back = recordsOf(family()).find(({ version: v }) => idsOf(v) === "a b")!;
		assert.deepEqual([jobStore.listJobs(back.recordId).map((job) => job.id), readRaw(back.recordId).settings], [[jobOfFirst], { thinkingLevel: "high" }]);
	});
	for (const id of ["../x", "a/b", "", "a".repeat(129), "con.txt", "%2e%2e", "fork_0123"]) {
		it(`refuses the family id ${JSON.stringify(id.slice(0, 20))}`, () => {
			assert.deepEqual(readFamily(id), { state: "unreadable" });
			assert.throws(() => updateFamily(id, () => newFamily(id, [version(messages("a"))])), SyncStoreError);
			assert.equal(fs.existsSync(path.join(root, "sync")), false);
		});
	}
	for (const id of ["__proto__", "constructor"]) {
		it(`the family id ${id} is only a text`, () => {
			updateFamily(id, () => newFamily(id, [version(messages("a"))]));
			assert.deepEqual(readFamily(id).state === "ok" && recordIdsOf(id), [id]);
		});
	}
	it("an id that is different only in its case never changes the other file", () => {
		const other = L.toUpperCase().replace("CHAT", "chat");
		oldLesson(L, "a b");
		const before = fs.readFileSync(chatFile(L));
		assert.throws(() => updateFamily(other, () => newFamily(other, [version(messages("z"))])), (error: InstanceType<typeof SyncStoreError>) => error.code === "id");
		assert.deepEqual(fs.readFileSync(chatFile(L)), before);
		// The same in the folder of the family files.
		clean();
		receive([], [{ id: "d", family: L, messageIds: ["a"], mode: "delete-nodes", cancelled: false }]);
		const file = fs.readFileSync(familyFile(L));
		assert.throws(() => updateFamily(other, () => newFamily(other, [version(messages("z"))])), SyncStoreError);
		assert.deepEqual([fs.readFileSync(familyFile(L)), fs.existsSync(PATHS.chats) ? fs.readdirSync(PATHS.chats) : []], [file, []]);
	});
	it("a second version never takes the file of another lesson", () => {
		const twoVersions = () => updateFamily(L, () => newFamily(L, [version(messages("a b")), version(messages("a c"))]));
		twoVersions();
		const copy = recordIdsOf(L).find((id) => id !== L)!;
		// The same name, and a name that is different only in its case.
		for (const other of [copy, copy.toUpperCase()]) {
			clean();
			oldLesson(other, "z");
			const before = fs.readFileSync(chatFile(other));
			assert.throws(twoVersions, { code: "id" });
			assert.deepEqual([fs.readFileSync(chatFile(other)), fs.readdirSync(PATHS.chats)], [before, [`${other}.json`]]);
		}
	});
	it("a file with another id inside is unreadable, and nothing writes to it", () => {
		oldLesson(L, "a b", { id: "chat_other" });
		assert.deepEqual(readFamily(L), { state: "unreadable" });
		assert.throws(() => updateFamily(L, () => newFamily(L)), { code: "unreadable" });
		assert.equal(readRaw(L).id, "chat_other");
	});
});

describe("files that this app cannot read", () => {
	const states: [string, () => string, string][] = [
		["a damaged lesson", () => { oldLesson(L, "a"); fs.writeFileSync(chatFile(L), "{\"id\":"); return chatFile(L); }, "unreadable"],
		["a newer lesson", () => { oldLesson(L, "a", { version: 99 }); return chatFile(L); }, "newer"],
		["a family file with a missing end", () => { receive([], [{ id: "d", family: L, messageIds: ["a"], mode: "delete-nodes", cancelled: false }]); oldLesson(L, "b c"); updateFamily(L, (mine) => deleteVersion(mine!, mine!.versions[0]!, "preserve-graph", "d2", clock())); fs.truncateSync(familyFile(L), fs.statSync(familyFile(L)).size - 5); return familyFile(L); }, "unreadable"],
		["an empty family file", () => { fs.mkdirSync(path.dirname(familyFile(L)), { recursive: true }); fs.writeFileSync(familyFile(L), ""); return familyFile(L); }, "unreadable"],
		["a newer family file", () => { fs.mkdirSync(path.dirname(familyFile(L)), { recursive: true }); fs.writeFileSync(familyFile(L), `${JSON.stringify({ version: 99, id: L })}\n`); return familyFile(L); }, "newer"],
	];
	for (const [name, make, state] of states) {
		it(`${name}: the read says "${state}", and a write refuses with a clear message and changes no byte`, () => {
			const { error } = console;
			console.error = () => undefined;
			try {
				const file = make();
				const before = fs.readFileSync(file);
				assert.deepEqual(readFamily(L), { state });
				assert.throws(() => updateFamily(L, () => newFamily(L)), (thrown: Error & { code: string }) => thrown.code === state && /lesson/.test(thrown.message) && !thrown.message.includes("/"));
				assert.deepEqual(fs.readFileSync(file), before);
				assert.equal(recoverFamilies(), 0);
				assert.doesNotThrow(listTrash);
			} finally {
				console.error = error;
			}
		});
	}
	it("a write of another program at the same time is not lost", () => {
		oldLesson(L, "a b");
		let runs = 0;
		updateFamily(L, (mine) => {
			if (runs++ === 0) chatStore.saveMessages(L, messages("a b c"));
			return deleteVersion(mine!, mine!.versions[0]!, "preserve-graph", "d", clock());
		});
		assert.deepEqual([runs, textsOf(family())], [2, ["a b c"]]);
	});
	it("a program that writes again and again gives a clear error", () => {
		oldLesson(L, "a b");
		let n = 0;
		assert.throws(() => updateFamily(L, (mine) => { chatStore.saveMessages(L, messages(`a b c${n++}`)); return mine!; }), { code: "busy" });
	});
});

// ─── A stop after each change ────────────────────────────────────────────────

/** Each one starts with two versions of the lesson, one more version in the Trash, folders and jobs. */
function world(): void {
	clean();
	oldLesson(L, "a b");
	receive([version(messages("a x"), { name: { value: "Phone", change: NOW, by: "phone" } }), version(messages("a t"))]);
	const [, second] = recordIdsOf(L) as [string, string];
	sourceOrganizationStore.write({ version: 1, folders: [{ id: "f", name: "F", parentId: null, createdAt: iso(NOW) }, { id: "g", name: "G", parentId: null, createdAt: iso(NOW) }], placements: { [L]: { folderId: "f" }, [second]: { folderId: "g" } } });
	updateFamily(L, (mine) => {
		const gone = deleteVersion(mine!, mine!.versions.find((v) => idsOf(v) === "a t")!, "delete-nodes", "d0", clock());
		return { ...gone, trash: gone.trash.map((entry) => ({ ...entry, daysLeft: 7 })) };
	});
	for (const id of recordIdsOf(L)) jobStore.createJob({ kind: "research", chatId: id, toolCallId: id });
}
const pick = (mine: SyncFamily | null, ids: string) => mine!.versions.find((v) => idsOf(v) === ids)!;
const changes: [string, (mine: SyncFamily | null) => SyncFamily][] = [
	["delete the first version", (mine) => deleteVersion(mine!, pick(mine, "a b"), "delete-nodes", "d1", clock())],
	["delete the copy", (mine) => deleteVersion(mine!, pick(mine, "a x"), "preserve-graph", "d1", clock())],
	["delete all versions", (mine) => { const one = deleteVersion(mine!, pick(mine, "a b"), "delete-nodes", "d1", clock()); return deleteVersion(one, one.versions[0]!, "delete-nodes", "d2", clock()); }],
	["restore a version", (mine) => restoreVersion(mine!, mine!.trash[0]!.version, clock())],
	["continue both versions and receive a new one", (mine) => mergeFamily(L, mine, { versions: [version(messages("a b c")), version(messages("a x y")), version(messages("a q"))], deletes: [] }, { from: "phone", carrier: PHONE, now: NOW }, () => []).family],
	["rename and move a copy", (mine) => ({ ...mine!, versions: mine!.versions.map((v) => (idsOf(v) === "a x" ? moveVersion(renameVersion(v, "New", clock()), "f", clock()) : v)) })],
	["continue the first version", (mine) => continueVersion(mine!, pick(mine, "a b"), { messages: messages("a b c") }, clock())],
	["start the days of the Trash", (mine) => startTrashDays({ ...mine!, trash: mine!.trash.map((entry) => ({ ...entry, daysLeft: null })) }, new Set(mine!.trash.map((entry) => trashKey(entry.version))))],
];
/** What a learner sees: the texts, names and folders of the lessons, the Trash with its days, and the lesson of each job. */
function seen(): unknown {
	const { versions, trash, deletes } = family();
	const jobs = recordsOf({ id: L, versions }).map(({ recordId, version: v }) => [idsOf(v), jobStore.listJobs(recordId).map((job) => job.toolCallId).sort()]);
	return {
		lessons: versions.map((v) => [idsOf(v), v.name.value, v.folder.value, v.carrier]).sort(),
		trash: trash.map(({ version: v, daysLeft }) => [idsOf(v), v.name.value, v.folder.value, daysLeft]).sort(),
		deletes: deletes.map(({ id, cancelled, heldIds }) => [id, cancelled, heldIds]).sort(),
		jobs: jobs.sort(),
		files: recordIdsOf(L).map((id) => chatStore.getChat(id)?.messages.map((m) => m.id).join(" ")).sort(),
	};
}

describe("a stop of the app after each change of a file", () => {
	for (const [name, change] of changes) for (const half of [false, true]) {
		it(`${name}${half ? ", with half a write" : ""}: the state before or after, and no message is lost`, () => {
			world();
			const before = seen();
			const lost = (texts: string[]) => ["a b", "a t", "a x"].filter((text) => !texts.some((other) => other.startsWith(text)));
			updateFamily(L, change);
			const wanted = seen();
			assert.deepEqual(recoverFamilies(), 0);
			assert.deepEqual(seen(), wanted, "a start after a complete write changes nothing");
			let stops = 0;
			for (let done = false; !done; stops++) {
				world();
				done = stopAfter(stops, () => updateFamily(L, change), half);
				assert.deepEqual(lost(textsOf(family())), [], `the read before the start, stop ${stops}`);
				// A stop in the repair too, and then a complete repair.
				stopAfter(stops % 4, () => recoverFamilies(), half);
				assert.equal(recoverFamilies(), 0);
				const now = seen();
				assert.deepEqual(now, JSON.stringify(now) === JSON.stringify(before) ? before : wanted, `stop ${stops}`);
				assert.deepEqual(lost(textsOf(family())), []);
			}
			assert.ok(stops > 2);
		});
	}
});

describe("a disk that refuses a write", () => {
	for (const [name, change] of changes) {
		it(`${name} on a full disk: an error, and nothing is lost`, () => {
			world();
			const before = seen();
			assert.throws(() => withDiskError("ENOSPC", (writer) => writer === "writeFileSync", () => updateFamily(L, change)), { code: "ENOSPC" });
			assert.deepEqual(seen(), before);
			assert.deepEqual(fs.readdirSync(path.dirname(familyFile(L))), [`${L}.jsonl`], "no part of a write stays");
			updateFamily(L, change); // the next try works
		});
	}
	it("a lesson file that cannot change: the lesson stays, and the next start completes the delete", () => {
		world();
		assert.throws(() => withDiskError("EPERM", (writer, file) => writer === "unlinkSync" && file.endsWith(`${L}.json`) || writer === "renameSync" && file.endsWith(`${L}.json`), () => updateFamily(L, changes[0]![1])), { code: "EPERM" });
		assert.deepEqual(textsOf(family()), ["a b", "a t", "a x"]);
		assert.equal(chatStore.getChat(L)?.messages.length, 2);
		assert.equal(recoverFamilies(), 0);
		assert.deepEqual([family().versions.map(idsOf), family().trash.length], [["a x"], 2]);
	});
	it("a message that the learner adds after a stopped delete keeps the lesson", () => {
		oldLesson(L, "a b");
		assert.throws(() => withDiskError("EPERM", (writer, file) => writer === "unlinkSync" && file.endsWith(`${L}.json`), () => updateFamily(L, (mine) => deleteVersion(mine!, mine!.versions[0]!, "delete-nodes", "d", clock()))), { code: "EPERM" });
		chatStore.saveMessages(L, messages("a b c"));
		assert.equal(recoverFamilies(), 0);
		assert.deepEqual(family().versions.map(idsOf), ["a b c"]);
	});
});
