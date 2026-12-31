/**
 * The delete of one version of a lesson never moves another one (ADR 0005, S2):
 * strange orders of the versions, an error at each write, a retry after it, a
 * program that writes at the same time, and lessons that the rules cannot read.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { subscribe } from "@orbitutor/core/events";
import { newFamily, recordsOf, type SyncFamily } from "@orbitutor/core/sync/index";
import { idsOf, iso, NOW, user, version } from "./helpers/sync-records.ts";
import { withDiskError, withoutDiskSync } from "./helpers/sync-disk.ts";

withoutDiskSync();

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-delete-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
const { PATHS, SOURCE_ORGANIZATION_FILE } = await import("#server/config.ts");
const { stores } = await import("../src/server/stores.ts");
const { receiveFamily } = await import("./helpers/receive-family.ts");
const { deleteChatSession } = await import("../src/server/chats.ts");
const { deleteSources } = await import("../src/server/source-deletion.ts");
const { moveChatsToTrash, startTrash } = await import("../src/server/trash.ts");
const { GET: getChatRoute } = await import("#server/routes/chats/[id].ts");
const { versionOfRaw } = await import("../src/store/raw-lesson.ts");
const { beginTurn, endTurn, isTurnRunning } = await import("../src/server/turn-liveness.ts");
const { chatStore, jobStore, sourceOrganizationStore, syncStore } = stores;

beforeEach(() => { for (const name of fs.readdirSync(root)) fs.rmSync(path.join(root, name), { recursive: true, force: true }); });
after(() => fs.rmSync(root, { recursive: true, force: true }));

const L = "chat_mv27rrra_feff23b6";
const messages = (ids: string) => ids.split(" ").map((id) => user(id));
const chatFile = (id: string) => path.join(PATHS.chats, `${id}.json`);
const familyFile = (id: string) => path.join(root, "sync", "families", `${id}.jsonl`);
const filesOf = (family = L) => syncStore.lessonFinder()(family);
const textOf = (id: string) => (chatStore.getChat(id)?.messages ?? []).map((m) => m.id).join(" ");
const quiet = <T>(work: () => T): T => { const { error, warn } = console; console.error = console.warn = () => undefined; try { return work(); } finally { Object.assign(console, { error, warn }); } };
function family(id = L): SyncFamily {
	const read = syncStore.readFamily(id);
	assert.equal(read.state, "ok");
	return (read as { family: SyncFamily }).family;
}
const state = () => ({ files: filesOf().map(textOf).sort(), trash: family().trash.map((entry) => idsOf(entry.version)).sort(), waits: fs.existsSync(familyFile(L)) && fs.readFileSync(familyFile(L), "utf8").includes('"pending"') });

const doneJob = (chatId: string, toolCallId: string) => jobStore.updateJob(jobStore.createJob({ kind: "research", chatId, toolCallId }).id, { status: "done" });
/** Three versions. Each one has a folder and a job with its own text as the name. */
const TEXTS = ["a b", "a x", "a y"];
function world(texts = TEXTS): void {
	fs.rmSync(root, { recursive: true, force: true });
	syncStore.updateFamily(L, () => newFamily(L, texts.map((text) => version(messages(text)))));
	const folders = texts.map((text, i) => ({ id: `f${i}`, name: text, parentId: null, createdAt: iso(NOW) }));
	sourceOrganizationStore.write({ version: 1, folders, placements: Object.fromEntries(filesOf().map((id) => [id, { folderId: folders.find((f) => f.name === textOf(id))!.id }])) });
	for (const id of filesOf()) doneJob(id, textOf(id));
}
const recordOf = (text: string) => filesOf().find((id) => textOf(id) === text)!;
/** Each lesson has its own folder and its own job. */
function checkPlaces(): void {
	const { folders, placements } = sourceOrganizationStore.read();
	for (const id of filesOf()) {
		assert.equal(folders.find((f) => f.id === placements[id]?.folderId)?.name, textOf(id), "the folder");
		assert.deepEqual(jobStore.listJobs(id).map((job) => job.toolCallId), [textOf(id)], "the job");
	}
}

/** The last two versions start with the same new message. Thus the sequence of the versions decides which one gets which id. */
describe("the delete of one version", () => {
	it("20 lessons with 3 versions: only the text of the selected file goes to the Trash", () => {
		for (let n = 0; n < 20; n++) {
			const id = `chat_mv27rrra_${String(n).padStart(8, "0")}`;
			syncStore.updateFamily(id, () => newFamily(id, ["b", "x y", "x z"].map((rest) => version(messages(`a${n} ${rest.replaceAll(/\w/g, `$&${n}`)}`)))));
			const files = filesOf(id);
			const selected = files[n % 3]!;
			const texts = new Map(files.map((file) => [file, textOf(file)]));
			moveChatsToTrash([selected], "preserve-graph");
			assert.deepEqual(family(id).trash.map((entry) => idsOf(entry.version)), [texts.get(selected)]);
			assert.deepEqual(filesOf(id).map(textOf).sort(), files.filter((file) => file !== selected).map((file) => texts.get(file)).sort());
		}
	});
	it("a save that changes nothing keeps each version in its own file", () => {
		for (let n = 0; n < 20; n++) {
			const id = `chat_mv27rrra_${String(n).padStart(8, "0")}`;
			syncStore.updateFamily(id, () => newFamily(id, ["b", "x y", "x z", "x q w"].map((rest) => version(messages(`a${n} ${rest.replaceAll(/\w/g, `$&${n}`)}`)))));
			const before = filesOf(id).map((file) => [file, textOf(file)]);
			syncStore.updateFamily(id, (mine) => ({ ...mine!, versions: [...mine!.versions] }));
			assert.deepEqual(filesOf(id).map((file) => [file, textOf(file)]), before);
			assert.deepEqual(recordsOf(family(id)).map(({ recordId, version: v }) => [recordId, idsOf(v)]).sort(), before.sort());
		}
	});

	const late: [string, (file: string, n: number) => boolean][] = [
		["the list of the folders", (file) => file === SOURCE_ORGANIZATION_FILE],
		["a job", (file) => file.includes(`${path.sep}jobs${path.sep}`)],
		["the last write of the family file", (file, n) => file === familyFile(L) && n === 2],
	];
	for (const [name, isBad] of late) for (const text of TEXTS) {
		it(`"${text}", with an error at ${name}: it is a success, and the app ends the work later`, () => {
			world();
			const selected = recordOf(text);
			const changed: string[] = [];
			const stop = subscribe((event) => void changed.push(event.type));
			let familyWrites = 0;
			let errors = 0;
			withDiskError("ENOSPC", (writer, file) => {
				if (writer !== "renameSync") return false;
				if (file === familyFile(L)) familyWrites++;
				const bad = isBad(file, familyWrites);
				if (bad) errors++;
				return bad;
			}, () => moveChatsToTrash([selected], "preserve-graph"));
			stop();
			const rest = TEXTS.filter((other) => other !== text);
			assert.ok(errors > 0 && changed.includes("chats-changed"), "the write failed, and the screens know the change");
			assert.deepEqual(state(), { files: rest, trash: [text], waits: true });
			assert.equal(syncStore.recoverFamilies(), 0);
			assert.deepEqual(state(), { files: rest, trash: [text], waits: false });
			checkPlaces();
		});
	}

	for (const text of TEXTS) {
		it(`"${text}", with an error at each lesson file, and then a retry: no other version goes away`, async () => {
			const rest = TEXTS.filter((other) => other !== text);
			for (let bad = 1, ended = false; !ended; bad++) for (const other of [undefined, ...rest]) {
				world();
				const selected = recordOf(text);
				let n = 0;
				const run = () => withDiskError("EPERM", (writer, file) => (writer === "renameSync" || writer === "unlinkSync") && path.dirname(file) === PATHS.chats && ++n === bad, () => moveChatsToTrash([selected], "preserve-graph"));
				try {
					run();
					ended = true;
				} catch (error) {
					assert.equal((error as { code?: string }).code, "not_saved");
					for (const each of TEXTS) assert.ok([...state().files, ...state().trash].includes(each), `${each} is still there`);
					// The app can repair the family before the learner tries again.
					if (other) syncStore.recoverFamilies();
					const outcome = await deleteChatSession(selected, "preserve-graph");
					assert.ok(outcome.ok, "the retry is a success, also when the record is gone");
				}
				assert.deepEqual(state(), { files: rest, trash: [text], waits: false }, `error ${bad}`);
				checkPlaces();
				// The record can have another version now. The next delete is for that one.
				if (filesOf().includes(selected)) {
					const now = textOf(selected);
					moveChatsToTrash([selected], "preserve-graph");
					assert.ok(!state().files.includes(now));
				}
			}
		});
	}
	it("a lesson that the learner continues after the error goes to the Trash with its new message", () => {
		world(["a b"]);
		assert.throws(() => withDiskError("EPERM", (writer) => writer === "unlinkSync", () => moveChatsToTrash([L], "preserve-graph")), { code: "not_saved" });
		chatStore.saveMessages(L, messages("a b c"));
		moveChatsToTrash([L], "preserve-graph");
		assert.deepEqual([state().files, state().trash.includes("a b c")], [[], true]);
	});
	describe("the learner opens the lesson after a delete that stopped", () => {
		const open = async () => assert.equal((await getChatRoute(new Request(`http://x/api/chats/${L}`), { params: Promise.resolve({ id: L }) })).status, 200);
		/** The delete of the first version stops at the change number `bad` of a lesson file. */
		const stopAt = (bad: number) => {
			world();
			let n = 0;
			const selected = textOf(L);
			assert.throws(() => withDiskError("EPERM", (writer, file) => (writer === "renameSync" || writer === "unlinkSync") && path.dirname(file) === PATHS.chats && ++n === bad, () => moveChatsToTrash([L], "preserve-graph")), { code: "not_saved" });
			return selected;
		};
		for (const bad of [1, 2]) {
			it(`error ${bad}, before the repair: the next delete completes the first one`, async () => {
				const selected = stopAt(bad);
				await open();
				assert.ok((await deleteChatSession(L, "preserve-graph")).ok);
				assert.deepEqual([state().trash, state().files.length], [[selected], 2]);
			});
			it(`error ${bad}, after the repair: the next delete takes the version that the learner sees`, async () => {
				const selected = stopAt(bad);
				syncStore.recoverFamilies();
				const other = textOf(L);
				assert.notEqual(other, selected);
				await open();
				assert.ok((await deleteChatSession(L, "preserve-graph")).ok);
				assert.deepEqual([state().trash, state().files.length], [[selected, other].sort(), 1]);
			});
		}
		it("the selected version is still in the lessons, in another file: the next delete takes it", async () => {
			world(["a b"]);
			assert.throws(() => withDiskError("ENOSPC", (_writer, file) => file === familyFile(L), () => moveChatsToTrash([L], "preserve-graph")), { code: "disk_full" });
			syncStore.updateFamily(L, (now) => ({ ...now!, versions: [{ ...version(messages("a c")), createdAt: iso(0) }, ...now!.versions] }));
			assert.equal(textOf(L), "a c");
			await open();
			assert.ok((await deleteChatSession(L, "preserve-graph")).ok);
			assert.deepEqual([state().trash, state().files], [["a b"], ["a c"]]);
		});
	});
	it("an unknown session is still not found", async () => {
		assert.deepEqual(await deleteChatSession("chat_mv27rrra_00000000", "preserve-graph"), { ok: false, status: 404, code: "not_found", error: "No such session" });
	});
	it("the repair waits while work runs in a version of the lesson", () => {
		world();
		withDiskError("ENOSPC", (_writer, file) => file === SOURCE_ORGANIZATION_FILE, () => moveChatsToTrash([recordOf("a x")], "preserve-graph"));
		const busy = filesOf()[1]!;
		beginTurn(busy);
		try {
			assert.equal(syncStore.recoverFamilies(isTurnRunning), 0);
			assert.equal(state().waits, true);
		} finally {
			endTurn(busy);
		}
		syncStore.recoverFamilies(isTurnRunning);
		assert.equal(state().waits, false);
	});
	it("the timer completes a delete that stopped with a late error", (t) => {
		world();
		t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
		const stop = startTrash();
		try {
			withDiskError("ENOSPC", (_writer, file) => file === SOURCE_ORGANIZATION_FILE, () => moveChatsToTrash([recordOf("a x")], "preserve-graph"));
			assert.equal(state().waits, true);
			t.mock.timers.tick(31_000);
			assert.equal(state().waits, false);
		} finally {
			stop();
		}
	});
	it("work that starts in another version during the wait stops the delete", async () => {
		world();
		const [first, other] = filesOf();
		const before = state();
		const outcome = deleteChatSession(first!, "preserve-graph");
		beginTurn(other!);
		try {
			assert.partialDeepStrictEqual(await outcome, { ok: false, status: 409 });
			assert.deepEqual(state(), before);
		} finally {
			endTurn(other!);
		}
	});
	it("a job that changes during a selection is in the list of the selection", () => {
		syncStore.readJobsOnce(() => {
			assert.deepEqual(jobStore.listJobs(L), []);
			doneJob(L, "t");
			assert.deepEqual(jobStore.listJobs(L).map((job) => job.status), ["done"]);
		});
	});
	it("a selection reads the jobs one time", () => {
		const ids = Array.from({ length: 12 }, (_, n) => {
			const { id } = chatStore.createChat(`Lesson ${n}`);
			chatStore.saveMessages(id, [user(`m${n}`)]);
			doneJob(id, `t${n}`);
			return id;
		});
		const { readdirSync } = fs;
		let reads = 0;
		fs.readdirSync = ((...args: Parameters<typeof readdirSync>) => { if (String(args[0]).endsWith("jobs")) reads++; return readdirSync(...args); }) as typeof fs.readdirSync;
		syncBuiltinESMExports();
		try {
			deleteSources({ sourceIds: ids, folderIds: [], deleteSessions: true });
		} finally {
			fs.readdirSync = readdirSync;
			syncBuiltinESMExports();
		}
		assert.equal(reads, 1);
		assert.deepEqual([syncStore.listTrash().length, ...ids.map((id) => jobStore.listJobs(id).length)], [12, ...ids.map(() => 0)]);
		const { id } = chatStore.createChat("New");
		doneJob(id, "new");
		assert.equal(jobStore.listJobs(id).length, 1, "the next read is new");
	});
});

describe("another program writes at the same time", () => {
	/** Runs `other` directly before the first change of a file that `isIt` selects. */
	function during(isIt: (writer: string, file: string) => boolean, other: () => void, work: () => void): void {
		let ran = false;
		withDiskError("none", (writer, file) => {
			if (!ran && isIt(writer, file)) {
				ran = true;
				other();
			}
			return false;
		}, work);
		assert.ok(ran);
	}
	const raw = (id: string, change: (record: { messages: unknown[] }) => void) => {
		const record = JSON.parse(fs.readFileSync(chatFile(id), "utf8")) as { messages: unknown[] };
		change(record);
		const file = path.join(root, "other-program");
		fs.writeFileSync(file, JSON.stringify(record));
		fs.renameSync(file, chatFile(id));
	};
	for (const text of TEXTS) for (const target of TEXTS) {
		it(`a new message in "${target}" during the delete of "${text}" stays`, () => {
			world();
			const [selected, touched] = [recordOf(text), recordOf(target)];
			during((writer, file) => writer === "renameSync" && file === familyFile(L), () => raw(touched, (record) => void record.messages.push(user("new"))), () => {
				try {
					moveChatsToTrash([selected], "preserve-graph");
				} catch (error) {
					assert.equal((error as { code?: string }).code, "lesson_busy");
				}
			});
			syncStore.recoverFamilies();
			const all = [...state().files, ...state().trash];
			assert.ok(all.includes(`${target} new`), `${JSON.stringify(state())}`);
			for (const other of TEXTS) assert.ok(all.some((one) => one.startsWith(other)));
		});
	}
	it("a change of the family file by another program is not lost", () => {
		world();
		const other = { id: "d-other", family: L, messageIds: ["q"], mode: "preserve-graph" as const, cancelled: false, heldIds: [] };
		let ran = false;
		during((writer, file) => writer === "renameSync" && path.dirname(file) === PATHS.chats, () => {
			if (ran) return;
			ran = true;
			const lines = fs.readFileSync(familyFile(L), "utf8").split("\n");
			const head = JSON.parse(lines[0]!) as { deletes: unknown[] };
			head.deletes.push(other);
			fs.writeFileSync(familyFile(L), [JSON.stringify(head), ...lines.slice(1)].join("\n"));
		}, () => moveChatsToTrash([L], "preserve-graph"));
		assert.deepEqual([state().files.length, state().trash.length, family().deletes.some((d) => d.id === other.id)], [2, 1, true]);
	});
	it("the folder of the family files is on the disk before a lesson file goes away, and the lessons before the last write", () => {
		world();
		const steps: string[] = [];
		const { openSync, fsyncSync, unlinkSync, renameSync } = fs;
		const open = new Map<number, string>();
		Object.assign(fs, {
			openSync: (...args: Parameters<typeof openSync>) => { const fd = openSync(...args); open.set(fd, String(args[0])); return fd; },
			fsyncSync: (fd: number) => { const name = path.basename(open.get(fd) ?? ""); if (["families", "chats"].includes(name)) steps.push(`sync ${name}`); fsyncSync(fd); },
			unlinkSync: (file: string) => { if (path.dirname(file) === PATHS.chats) steps.push("remove a lesson"); unlinkSync(file); },
			renameSync: (from: string, to: string) => { if (to === familyFile(L)) steps.push("write the family"); if (path.dirname(to) === PATHS.chats) steps.push("write a lesson"); renameSync(from, to); },
		});
		syncBuiltinESMExports();
		try {
			moveChatsToTrash([L], "preserve-graph");
		} finally {
			Object.assign(fs, { openSync, fsyncSync, unlinkSync, renameSync });
			syncBuiltinESMExports();
		}
		assert.deepEqual(steps, ["write the family", "sync families", "write a lesson", "sync chats", "remove a lesson", "sync chats", "write the family"]);
	});
});

describe("a lesson that the rules cannot read", () => {
	const bad: [string, unknown[]][] = [
		["a message with no id", [user("a"), { role: "user", content: "no id", timestamp: 1 }]],
		["an empty message", [null, user("a")]],
		["two messages with one id", [user("a"), user("b"), { ...user("a"), content: "the other text" }]],
		["a message with no content", [user("a"), { id: "b", role: "assistant", timestamp: 1 }]],
		["a message with no role", [{ id: "b", content: "x", timestamp: 1 }]],
	];
	const write = (list: unknown, extra: object = {}): Record<string, unknown> => {
		const record = { id: L, title: "Tides", createdAt: iso(NOW), updatedAt: iso(NOW), messages: list, settings: { thinkingLevel: "high" }, unknownField: { a: 1 }, version: 2, ...extra };
		fs.mkdirSync(PATHS.chats, { recursive: true });
		fs.writeFileSync(chatFile(L), JSON.stringify(record));
		return record;
	};
	const saved = () => JSON.parse(fs.readFileSync(chatFile(L), "utf8")) as Record<string, unknown>;
	for (const [name, list] of bad) for (const mode of ["preserve-graph", "delete-nodes"] as const) {
		it(`${name}, ${mode}: it can go to the Trash, come back with each byte of its text, and end`, () => {
			const record = write(list);
			assert.deepEqual(quiet(() => syncStore.readFamily(L)), { state: "unreadable" }, "it never syncs");
			quiet(() => moveChatsToTrash([L], mode));
			assert.deepEqual([fs.existsSync(chatFile(L)), syncStore.listTrash().map((entry) => entry.name)], [false, ["Tides"]]);
			const shown = () => new Map(syncStore.listTrash().map((entry) => [entry.family, new Set([entry.key])]));
			assert.equal(syncStore.restoreFromTrash(shown()), 0);
			const { version: _version, ...rest } = record;
			const { version: _saved, ...now } = saved();
			assert.deepEqual(now, rest);
			quiet(() => moveChatsToTrash([L], mode));
			assert.equal(syncStore.eraseFromTrash(), 0);
			assert.deepEqual([syncStore.listTrash(), fs.existsSync(chatFile(L))], [[], false]);
		});
	}
	it("each message of its version has its own id", () => {
		for (const [name, list] of bad) {
			const ids = versionOfRaw(write(list) as never, { value: null, change: 0, by: "computer" }).messages.map((m) => m.id);
			assert.deepEqual([ids.length, new Set(ids).size], [list.length, list.length], name);
		}
	});
	it("bad side chats, turns and extractions do not stop the delete", () => {
		for (const extra of [{ sideChats: [null] }, { turns: {} }, { extractions: [3] }, { sideChats: [{ id: "s", messages: 4 }] }, { messages: 7 }]) {
			write([user("a")], extra);
			quiet(() => moveChatsToTrash([L], "delete-nodes"));
			assert.equal(fs.existsSync(chatFile(L)), false);
			quiet(() => syncStore.eraseFromTrash());
		}
	});
	it("no data of another device changes it", () => {
		const record = write(bad[2]![1]);
		const arrival = { from: "phone" as const, carrier: "p", now: NOW };
		assert.throws(() => quiet(() => receiveFamily(L, { versions: [version(messages("a b c"))], deletes: [] }, arrival)), { code: "unreadable" });
		assert.deepEqual(saved(), record);
	});
	describe("no data of another device reaches it in each place", () => {
		const RAW = "RAW-TEXT-OF-THE-LEARNER";
		const onDisk = () => [familyFile(L), chatFile(L)].some((file) => fs.existsSync(file) && fs.readFileSync(file, "utf8").includes(RAW));
		const shown = () => new Map(syncStore.listTrash().map((entry) => [entry.family, new Set([entry.key])]));
		const places: [string, () => void][] = [
			["in the lessons", () => undefined],
			["in the Trash", () => void moveChatsToTrash([L], "preserve-graph")],
			["in a write that stopped", () => {
				moveChatsToTrash([L], "preserve-graph");
				withDiskError("EPERM", (writer, file) => writer === "renameSync" && file === chatFile(L), () => syncStore.restoreFromTrash(shown()));
				assert.deepEqual([fs.existsSync(chatFile(L)), fs.readFileSync(familyFile(L), "utf8").split("\n")[0]!.includes('"pending":true')], [false, true]);
			}],
		];
		for (const [name, bring] of places) it(name, () => {
			const record = write([user("a"), { role: "user", content: RAW, timestamp: 1 }, user("b")]);
			// The phone can calculate the made-up id from the lesson that it reads.
			const ids = versionOfRaw(record as never, { value: null, change: 0, by: "computer" }).messages.map((m) => m.id);
			quiet(bring);
			assert.deepEqual(quiet(() => syncStore.readFamily(L)), { state: "unreadable" });
			assert.throws(() => quiet(() => receiveFamily(L, { versions: [version([...ids, "new"].map((id) => user(id)))], deletes: [] }, { from: "phone", carrier: "p", now: NOW })), { code: "unreadable" });
			assert.ok(onDisk());
			quiet(() => { syncStore.recoverFamilies(); syncStore.restoreFromTrash(shown()); });
			assert.deepEqual(saved().messages, record.messages, "the learner can still bring it back");
		});
	});
	it("a stop during its delete, and the next start: the lesson is in the Trash as it was", () => {
		const record = write(bad[0]![1]);
		assert.throws(() => quiet(() => withDiskError("EPERM", (writer, file) => writer === "unlinkSync" && file === chatFile(L), () => moveChatsToTrash([L], "preserve-graph"))), { code: "not_saved" });
		assert.equal(syncStore.recoverFamilies(), 0);
		assert.equal(fs.existsSync(chatFile(L)), false);
		syncStore.restoreFromTrash(new Map(syncStore.listTrash().map((entry) => [entry.family, new Set([entry.key])])));
		assert.deepEqual(saved().messages, record.messages);
	});
	it("a damaged list of the folders does not stop a delete, and stays as it is", () => {
		world();
		fs.writeFileSync(SOURCE_ORGANIZATION_FILE, "{ damaged");
		quiet(() => moveChatsToTrash([recordOf("a b")], "preserve-graph"));
		assert.deepEqual([fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8"), filesOf().map(textOf).sort()], ["{ damaged", ["a x", "a y"]]);
		assert.equal(syncStore.listTrash().length, 1);
		assert.deepEqual(quiet(() => syncStore.readFamily(L)), { state: "unreadable" }, "the sync waits for the repair");
	});
	it("the shown ideas of a lesson with a bad message stay", () => {
		write(bad[0]![1]);
		const { id } = chatStore.createChat("Other");
		chatStore.saveMessages(id, messages("o"));
		stores.graphStore.appendNode({ id: "n", name: "n", statement: "s", aliases: [], createdAt: iso(NOW), provenance: [{ chatId: L, messageId: "a" }] });
		moveChatsToTrash([id], "delete-nodes");
		assert.equal(syncStore.eraseFromTrash(), 0);
		assert.equal(stores.graphStore.readNodes().length, 1);
	});
});
