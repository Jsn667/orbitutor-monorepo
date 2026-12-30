/** The lesson requests of the sync service (ADR 0005, S4): good, bad, repeated and too large bodies, the limits and what the answer says. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import workerThreads, { type Worker } from "node:worker_threads";
import { syncBuiltinESMExports } from "node:module";
import { after, beforeEach, describe, it } from "node:test";
import type { PracticeEvent } from "@orbitutor/core/practice-ledger";
import { familyHash, isLessonSize, messagesHash, nameHash, newFamily, parseFamily, trashKey, type Budget, type SyncVersion } from "@orbitutor/core/sync/index";
import { call, custom, DAY_MS, idsOf, reply, result, thread, user, version } from "./helpers/sync-records.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-service-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
const { body, diskOf, familyOf, get, getImage, L, manifest, OTHER_PHONE, P, PHONE, png, post, putImage, record, teach, wipe } = await import("./helpers/sync-service.ts");
const { stores } = await import("../src/server/stores.ts");
const { shownGraphStore } = await import("../src/server/shown-graph.ts");
const { endWork, runWork } = await import("../src/server/sync/run-work.ts");
const { receivedTotals, STORE_LIMITS } = await import("../src/store/sync-received.ts");
const { prepareReceived } = await import("../src/store/sync-prepare.ts");
const { parseJsonBody } = await import("../src/server/sync/scan.ts");
const { readyFolder } = await import("../src/store/sync-commit.ts");
const { syncStore, chatStore, practiceReviewStore } = stores;

beforeEach(() => wipe(root));
after(() => {
	endWork();
	fs.rmSync(root, { recursive: true, force: true });
});
const save = (id: string, ...versions: SyncVersion[]) => syncStore.updateFamily(id, () => newFamily(id, versions));
const T0 = Date.now() - 40 * DAY_MS;

describe("a lesson from a phone", () => {
	it("comes in, and the answer has the hashes of the disk", async () => {
		const sent = version([user("a"), reply("b"), user("c")]);
		const answer = await post(L, body(sent));
		assert.equal(answer.status, 200, JSON.stringify(answer.json));
		const family = familyOf();
		assert.equal(idsOf(family.versions[0]), "a b c");
		const { hash, nameHash: names, messagesHash: messages, place, knownIds, moved, full, early, leftOut } = answer.json;
		assert.deepEqual([hash, names, messages], [familyHash(family), nameHash(family), messagesHash(family.versions[0]!.messages)]);
		assert.deepEqual([place, knownIds, moved, full, early], ["here", [], [], 0, false]);
		assert.ok(leftOut && Object.values(leftOut).every((count) => count === 0), "the counts are there, also when they are 0");
		assert.equal(chatStore.getChat(L)?.messages.length, 3, "the learner can open it");
		assert.ok(!fs.existsSync(path.join(root, "sync", "ready")) || fs.readdirSync(path.join(root, "sync", "ready")).length === 0);
	});
	it("the same request again gives the same answer and changes no file", async () => {
		save(L, version([user("a"), user("b")]));
		const bytes = body(version([user("a"), user("b"), user("c")]), [record("d1", ["zz"])]);
		const first = await post(L, bytes);
		const disk = diskOf(root);
		const totals = receivedTotals();
		const second = await post(L, bytes);
		assert.deepEqual([second.status, second.json.hash, second.json.place], [200, first.json.hash, "here"]);
		assert.deepEqual(second.json.knownIds, ["a", "b", "c"]);
		assert.deepEqual([diskOf(root), receivedTotals()], [disk, totals]);
	});
	it("a fork gives two lessons, and the learner loses no message", async () => {
		save(L, version([user("a"), user("mine")]));
		const answer = await post(L, body(version([user("a"), user("theirs")])));
		assert.deepEqual([answer.json.place, familyOf().versions.map(idsOf).sort()], ["here", ["a mine", "a theirs"]]);
		assert.deepEqual(answer.json.knownIds, ["a"]);
		assert.equal(answer.json.messagesHash, messagesHash([user("theirs")]), "only the new messages");
	});
	it("a body with only delete records moves the version to the Trash and names it", async () => {
		const mine = version([user("a"), user("b")]);
		save(L, mine);
		const answer = await post(L, body(null, [record("d1", ["a", "b"])]));
		assert.deepEqual([answer.status, answer.json.place, answer.json.moved], [200, null, [trashKey(mine)]]);
		assert.deepEqual([familyOf().versions.length, familyOf().trash.length], [0, 1]);
	});
	it("a body with nothing in it is good, and it saves nothing", async () => {
		const answer = await post(L, body(null));
		assert.deepEqual([answer.status, answer.json.hash, syncStore.knowsFamily(L)], [200, familyHash(newFamily(L)), false]);
		assert.ok(!fs.existsSync(path.join(root, "sync", "families", `${L}.jsonl`)));
	});
	it("names a version that was deleted already", async () => {
		const mine = version([user("a"), user("b")]);
		save(L, mine);
		await post(L, body(null, [record("d1", ["a", "b"])]));
		assert.equal((await post(L, body(mine))).json.place, "trash");
		syncStore.updateFamily(L, (family) => ({ ...family!, trash: [] }));
		const answer = await post(L, body(mine));
		assert.deepEqual([answer.status, answer.json.place, familyOf().versions.length], [200, "deleted", 0]);
	});
	it("takes the device id only from the header", async () => {
		await post(L, { ...body(version([user("a")]), [record("d1", ["q"])]), carrier: "dev_liarAAAAAAAA", device: "dev_liarAAAAAAAA", from: "computer" });
		const text = fs.readdirSync(path.join(root, "sync", "families")).map((file) => fs.readFileSync(path.join(root, "sync", "families", file), "utf8")).join("");
		assert.ok(!text.includes("liar"));
		assert.deepEqual(familyOf().deletes.map((item) => item.carrier), [PHONE]);
		assert.equal((await post(L, body(null, [{ ...record("d2", ["q2"]), carrier: "dev_liarAAAAAAAA" }]))).json.reason, "field");
	});
	it("a practice result and a completed step go to the ledger one time, with the id of the phone", async () => {
		const tree = { nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }], edges: [], version: 1 } as never;
		save(L, version([teach("m1", "a", T0)], { tree }));
		const next = body(version([teach("m1", "a", T0), teach("m2", "b", T0 + 1000)]));
		assert.equal((await post(L, next)).status, 200);
		const session = body(version([{ ...reply("s1", [{ type: "toolCall", id: "c1", name: "conclude", arguments: { outcome: "solved" } }]), timestamp: T0 + 5000 } as never, result("s2", "c1", "conclude", "ok")], { kind: "practice", practiceSource: { lessonChatId: L, stepIds: ["a"] } }));
		assert.equal((await post(P, session)).status, 200);
		const lines = () => practiceReviewStore.readEvents().filter((event) => event.type !== "backfill").map((event) => [event.type, event.stepId, event.device]);
		assert.deepEqual(lines(), [["completed", "a", PHONE], ["review", "a", PHONE]]);
		await post(P, session);
		await post(L, next, OTHER_PHONE);
		assert.equal(lines().length, 2);
	});
	it("a practice result that another writer adds after the read does not come twice", async () => {
		const tree = { nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }], edges: [], version: 1 } as never;
		save(L, version([teach("m1", "a", T0)], { tree }));
		await runWork("hashFamily", { family: L });
		const { worker } = (globalThis as unknown as { __lhSyncWork: { worker: Worker } }).__lhSyncWork;
		let added = 0;
		worker.prependListener("message", (response: { output?: { lines?: PracticeEvent[] } }) => {
			const lines = response.output?.lines ?? [];
			if (lines.length > 0 && added++ === 0) practiceReviewStore.appendEvents(lines);
		});
		assert.equal((await post(L, body(version([teach("m1", "a", T0), teach("m2", "b", T0 + 1000)])))).status, 200);
		assert.deepEqual([added, practiceReviewStore.readEvents().filter((event) => event.type === "completed").length], [1, 1]);
	});
});

describe("a bad request for a lesson", () => {
	const good = () => body(version([user("a")]));
	it("without a device id, or with a false one, gets 401 at each route", async () => {
		for (const device of [null, "", "dev_x", "../../x", "phone"]) {
			for (const answer of [await manifest(undefined, device), await post(L, good(), device), await get(L, undefined, device), await putImage(png(1).id, png(1).bytes, device), await getImage(png(1).id, L, device)]) assert.deepEqual([answer.status, answer.json.code], [401, "no-device"]);
		}
		assert.equal(syncStore.knowsFamily(L), false);
	});
	it("with a bad id gets 400", async () => {
		for (const id of ["..", "a/b", "", "x".repeat(300), `fork_${"a".repeat(32)}`, "unknown"]) assert.deepEqual([(await post(id, good())).json.code, (await get(id)).json.code], ["bad-id", "bad-id"], id);
	});
	it("with a body that the parser refuses gets 400, a reason and no text of the body", async () => {
		save(L, version([user("a"), user("b")]));
		const disk = diskOf(root);
		const bad: unknown[] = ["", "{", "null", "[]", "{}", new Uint8Array([0x22, 0xff, 0xfe, 0x22]), { versions: [{ messages: "SECRET" }], deletes: [] }, { ...good(), unavailable: ["SECRET"] }, { ...good(), unavailable: "SECRET" }, { versions: [], deletes: [{ id: "SECRET" }] }];
		for (const item of bad) {
			const answer = await post(L, item);
			assert.deepEqual([answer.status, answer.json.code, typeof answer.json.reason], [400, "bad-body", "string"], JSON.stringify(item));
			assert.ok(!JSON.stringify(answer.json).includes("SECRET"));
		}
		assert.deepEqual(diskOf(root), disk);
	});
	it("that is too deep, has too many values, two versions or too many bytes gets 400 or 413 before the parse", async () => {
		const deep = `{"versions":${"[".repeat(100_000)}${"]".repeat(100_000)},"deletes":[]}`;
		assert.deepEqual([(await post(L, deep)).status, (await post(L, deep)).json.reason], [400, "too-deep"]);
		assert.deepEqual([(await post(L, `{"versions":[${"0,".repeat(2_100_000)}0]}`)).json.code], ["too-large"]);
		const one = (good() as { versions: unknown[] }).versions[0];
		assert.deepEqual([(await post(L, { versions: [one, one], deletes: [] })).status], [413]);
		const large = await post(L, new Uint8Array(26 * 1024 * 1024).fill(0x20));
		assert.deepEqual([large.status, large.json.code], [413, "too-large"]);
		assert.equal((await post(L, good(), PHONE, { "content-length": String(30 * 1024 * 1024) })).status, 413);
		assert.equal(syncStore.knowsFamily(L), false);
	});
	it("the look at the bytes alone finds too many values, before the parse makes objects", () => {
		const bytes = (text: string) => new TextEncoder().encode(text);
		assert.throws(() => parseJsonBody(bytes(`[${"0,".repeat(2_000_001)}0]`)), { code: "too-many" });
		assert.throws(() => parseJsonBody(bytes(`${"[".repeat(60)}`)), { code: "too-deep" }, "also when the JSON is damaged");
		assert.deepEqual(parseJsonBody(bytes('{"a":["[,\\\"",1]}')), { a: ['[,\"', 1] });
	});
	it("text with brackets, quotes and backslashes is no depth", async () => {
		const content = `${"[{".repeat(200)}\\"\\\\"${",".repeat(100)}`;
		assert.equal((await post(L, body(version([user("a", { content })])))).status, 200);
		assert.equal(familyOf().versions[0]!.messages[0]!.content, content);
	});
});

describe("a lesson that the sync must not change", () => {
	const send = () => post(L, body(version([user("a"), user("b"), user("c")]), [record("d1", ["a"])]));
	async function refuses(code: string) {
		const disk = diskOf(root);
		const answer = await send();
		assert.deepEqual([answer.status, answer.json.code], [409, code]);
		assert.deepEqual(diskOf(root), disk);
		assert.deepEqual([(await get(L)).json.code, (await manifest()).json.families.map((item: { state: string; hash?: string }) => [item.state, item.hash])], [code, [[code, undefined]]]);
	}
	const raw = [{ role: "user", content: "no id" }, user("x"), user("x")] as never;
	it("a raw record in the lessons, in the Trash and in `pending` is \"unreadable\"", async () => {
		save(L, version([user("a"), user("b")]));
		const file = path.join(root, "chats", `${L}.json`);
		const lesson = JSON.parse(fs.readFileSync(file, "utf8"));
		fs.writeFileSync(file, JSON.stringify({ ...lesson, messages: raw }));
		await refuses("unreadable");

		const { moveChatsToTrash } = await import("../src/server/trash.ts");
		moveChatsToTrash([L], "delete-nodes");
		assert.equal(chatStore.getChat(L) ?? null, null);
		await refuses("unreadable");

		// `pending`: the app stopped during the move to the Trash.
		wipe(root);
		save(L, version([user("a"), user("b")]));
		fs.writeFileSync(file, JSON.stringify({ ...lesson, messages: raw }));
		const { stopAfter } = await import("./helpers/sync-disk.ts");
		for (let steps = 1; ; steps++) {
			const isDone = stopAfter(steps, () => moveChatsToTrash([L], "delete-nodes"));
			const files = path.join(root, "sync", "families");
			if (fs.existsSync(files) && fs.readdirSync(files).some((name) => fs.readFileSync(path.join(files, name), "utf8").includes('"pending"'))) break;
			assert.ok(!isDone, "no stop left a pending write");
		}
		await refuses("unreadable");
	});
	it("a lesson of a newer app is \"newer\"", async () => {
		save(L, version([user("a"), user("b")]));
		const file = path.join(root, "chats", `${L}.json`);
		fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), version: 99 }));
		await refuses("newer");
	});
	it("another lesson with almost the same file name stays alone", async () => {
		save(L.toUpperCase(), version([user("a")]));
		const answer = await post(L, body(version([user("z")])));
		// On a disk that ignores the case, the read finds the file of the other lesson.
		assert.ok(["same-name", "unreadable"].includes(answer.json.code), answer.json.code);
		assert.deepEqual([answer.status, idsOf(familyOf(L.toUpperCase()).versions[0])], [409, "a"]);
	});
});

describe("the limits of the sync service", () => {
	const count = (hours: { at: number; bytes: number; deletes?: number }[], bytes = 0, lessons = 0) => {
		fs.mkdirSync(path.join(root, "sync"), { recursive: true });
		fs.writeFileSync(path.join(root, "sync", "received.json"), JSON.stringify({ bytes, lessons, hours }));
	};
	const hour = () => Math.floor(Date.now() / 3_600_000) * 3_600_000;
	it("the limits of the day and of all data come before the save, and known data always passes", async () => {
		const known = body(version([user("a")]));
		await post(L, known);
		const next = body(version([user("a"), user("b")]));
		for (const [code, status, set] of [
			["day-limit", 429, () => count([{ at: hour(), bytes: STORE_LIMITS.dayBytes }])],
			["total-limit", 413, () => count([], STORE_LIMITS.totalBytes)],
		] as const) {
			set();
			const answer = await post(L, next);
			assert.deepEqual([answer.status, answer.json.code, idsOf(familyOf().versions[0])], [status, code, "a"]);
			assert.equal((await post(L, known)).status, 200);
		}
		count([], 0, STORE_LIMITS.totalLessons);
		assert.deepEqual([(await post(P, known)).json.code, syncStore.knowsFamily(P)], ["total-limit", false]);
		assert.equal((await post(L, next)).status, 200, "no new lesson");
	});
	it("the new delete records of a day have a limit", async () => {
		count([{ at: hour(), bytes: 0, deletes: STORE_LIMITS.dayDeletes }]);
		assert.equal((await post(L, body(null, [record("d1", ["a"])]))).json.code, "day-limit");
		count([]);
		assert.equal((await post(L, body(null, [record("d1", ["a"])]))).status, 200);
		assert.equal(receivedTotals().dayDeletes, 1);
	});
	it("no data comes in when the count of the received data cannot be saved", async () => {
		const { withDiskError } = await import("./helpers/sync-disk.ts");
		const folder = readyFolder();
		const wire = parseFamily(body(version([user("a")])), L, "phone");
		const arrival = { from: "phone" as const, carrier: PHONE, now: Date.now() };
		fs.mkdirSync(folder, { recursive: true });
		const prepared = prepareReceived(L, wire, arrival, { unavailable: new Set(), folder });
		assert.ok(prepared.state === "ready");
		assert.throws(() => withDiskError("ENOSPC", (_name, file) => file.includes("received.json"), () => syncStore.commitLesson(prepared.write, prepared.growth, arrival.now)), { code: "ENOSPC" });
		assert.equal(syncStore.knowsFamily(L), false);
		assert.throws(() => withDiskError("EIO", (_name, file) => file.includes(`${path.sep}chats${path.sep}`), () => syncStore.commitLesson(prepared.write, prepared.growth, arrival.now)), { code: "EIO" });
		assert.deepEqual([syncStore.knowsFamily(L), receivedTotals().totalBytes, receivedTotals().totalLessons], [false, 0, 0], "a failed save costs nothing");
		assert.equal(syncStore.commitLesson(prepared.write, prepared.growth, arrival.now), true);
		assert.ok(receivedTotals().totalBytes > 0);
	});
	it("one phone can make only some unknown lessons known, and another phone still can", () => {
		const options = { unavailable: new Set<string>(), folder: readyFolder(), strangeLimit: 3 };
		const send = (index: number, carrier: string, dead: SyncVersion | null = null) => {
			const id = `chat_mv27rrr${index}_feff23b6`;
			const wire = parseFamily(body(dead, [record(`d${index}`, ["q"], "delete-nodes", id)]), id, "phone");
			options.folder = readyFolder();
			fs.mkdirSync(options.folder, { recursive: true });
			const prepared = prepareReceived(id, wire, { from: "phone", carrier, now: Date.now() }, options);
			if (prepared.state === "ready") syncStore.commitLesson(prepared.write, prepared.growth, Date.now());
			return prepared.state;
		};
		assert.deepEqual([0, 1, 2, 3, 0].map((index) => send(index, PHONE)), ["ready", "ready", "ready", "too-many-lessons", "ready"]);
		assert.equal(send(3, PHONE, version([user("q")])), "too-many-lessons", "also with a version that its own record deletes");
		assert.equal(send(5, PHONE, version([user("a")])), "ready", "a lesson with a message is not unknown");
		assert.equal(send(4, OTHER_PHONE), "ready");
	});
	it("with 10,000 unknown lessons of one phone, the graph and a lesson still work, and \"Remove device\" takes them all away", async () => {
		const id = (index: number) => `chat_mv27rrra_${String(index).padStart(8, "0")}`;
		await post(id(0), body(null, [record("d", ["q"], "delete-nodes", id(0))]));
		const folder = path.join(root, "sync", "families");
		const text = fs.readFileSync(path.join(folder, `${id(0)}.jsonl`), "utf8");
		for (let index = 1; index < 10_000; index++) fs.writeFileSync(path.join(folder, `${id(index)}.jsonl`), text.replaceAll(id(0), id(index)));
		assert.deepEqual(shownGraphStore.readNodes(), []);
		assert.equal((await post(L, body(version([user("a")])))).status, 200);
		assert.equal((await post(P, body(null, [record("d", ["q"], "delete-nodes", P)]))).json.code, "too-many-lessons");
		let turns = 0;
		const timer = setInterval(() => { turns++; }, 1);
		assert.equal(await syncStore.forgetDevice(PHONE), 0);
		clearInterval(timer);
		assert.ok(turns > 20, `the server answered other requests only ${turns} times`);
		assert.deepEqual([fs.readdirSync(folder), idsOf(familyOf().versions[0])], [[], "a"]);
	});
	it("another device cannot make a lesson so large that the learner has no place, but a larger own version stays", () => {
		const wire = (messages: SyncVersion["messages"], title = "Lesson") => parseFamily(body(version(messages, { name: { value: title, change: title === "Lesson" ? 0 : 5, by: "phone" } })), L, "phone");
		const long = [user("a"), user("b", { content: "x".repeat(5000) })];
		const prepare = (messages: SyncVersion["messages"], title?: string) => {
			const folder = readyFolder();
			fs.mkdirSync(folder, { recursive: true });
			const prepared = prepareReceived(L, wire(messages, title), { from: "phone", carrier: PHONE, now: Date.now() }, { unavailable: new Set(), folder, growthLimit: { items: 10, bytes: 4000, values: 1000 } });
			assert.ok(prepared.state === "ready");
			if (title) assert.ok(syncStore.commitLesson(prepared.write, prepared.growth, Date.now()));
			return prepared.answer.place;
		};
		save(L, version([user("a")]));
		assert.equal(prepare(long), "too-large");
		save(L, version(long));
		assert.equal(prepare(long), "here");
		assert.equal(prepare([...long, user("c")]), "too-large");
		assert.equal(prepare(long, "New name"), "here");
		assert.equal(familyOf().versions[0]!.name.value, "New name", "a new name of a large lesson still syncs");
	});
	it("false short texts for own messages do not hide the size: the limit is for what the computer saves", () => {
		const place = (own: SyncVersion["messages"], sent: SyncVersion["messages"], growthLimit: Required<Budget>) => {
			save(L, version(own));
			const folder = readyFolder();
			fs.mkdirSync(folder, { recursive: true });
			const prepared = prepareReceived(L, parseFamily(body(version(sent)), L, "phone"), { from: "phone", carrier: PHONE, now: Date.now() }, { unavailable: new Set(), folder, growthLimit });
			assert.ok(prepared.state === "ready");
			return prepared.answer.place;
		};
		const short = [user("a", { content: "" }), user("b", { content: "" }), user("p", { content: "x".repeat(500) })];
		assert.equal(place([user("a", { content: "x".repeat(2000) }), user("b", { content: "x".repeat(1800) })], short, { items: 10, bytes: 4000, values: 1000 }), "too-large", "the bytes");
		const many = (id: string) => user(id, { content: Array.from({ length: 40 }, () => ({ type: "text", text: "x" })) });
		assert.equal(place([many("a"), many("b")], short, { items: 10, bytes: 1_000_000, values: 200 }), "too-large", "the number of values");
		assert.equal(place([user("a"), user("b")], short, { items: 10, bytes: 4000, values: 200 }), "here");
	});
	it("the place that stays for the learner has the measure of the limit of a lesson, also for text that is not ASCII", async () => {
		const long = (count: number) => Array.from({ length: count }, (_, index) => user(`m${index}`, { content: "я".repeat(500_000) }));
		const refused = await post(L, body(version(long(11))));
		assert.deepEqual([refused.status, refused.json.place, syncStore.knowsFamily(L)], [200, "too-large", false]);
		assert.equal((await post(P, body(version(long(9))))).json.place, "here");
		assert.ok(isLessonSize([...chatStore.getChat(P)!.messages, user("own", { content: "я".repeat(900_000) })]), "the learner can go on");
	});
	it("too many requests for one lesson, and too much waiting work, get 429", async () => {
		const empty = body(null);
		const codes = new Map<string, number>();
		for (let index = 0; index < 205; index++) {
			const { status } = await post(L, index % 2 ? empty : "", PHONE);
			codes.set(String(status), (codes.get(String(status)) ?? 0) + 1);
		}
		assert.equal(codes.get("429"), 5);
		assert.equal((await post(P, empty)).status, 200, "another lesson still can");
		const many = await Promise.all(Array.from({ length: 30 }, (_, index) => runWork("hashFamily", { family: `x${index}` }).then(() => "ok", (error: { code: string }) => error.code)));
		assert.deepEqual([many.filter((code) => code === "ok").length, many.filter((code) => code === "try-later").length], [16, 14]);
	});
	it("the worker gets the place of the data and no key of the learner", async () => {
		const Real = workerThreads.Worker;
		let env: object | undefined;
		workerThreads.Worker = class extends Real {
			constructor(...args: ConstructorParameters<typeof Real>) {
				env = args[1]?.env as object;
				super(...args);
			}
		} as typeof Real;
		syncBuiltinESMExports();
		process.env.OPENROUTER_API_KEY = "test-only";
		try {
			endWork();
			await runWork("hashFamily", { family: L });
			assert.deepEqual(env, { LH_DATA_DIR: root, NODE_ENV: "test" });
		} finally {
			workerThreads.Worker = Real;
			syncBuiltinESMExports();
			delete process.env.OPENROUTER_API_KEY;
		}
	});
	it("work that takes too long stops, no lesson changes, and the next work goes on", async () => {
		save(L, version([user("a")]));
		const bytes = new TextEncoder().encode(JSON.stringify(body(version(Array.from({ length: 4000 }, (_, index) => user(`m${index}`, { content: "x".repeat(3000) }))))));
		const input = { family: L, body: bytes, carrier: PHONE, now: Date.now(), folder: readyFolder() };
		await runWork("hashFamily", { family: L });
		await assert.rejects(runWork("receive", input, 5), { code: "too-slow" });
		assert.equal(idsOf(familyOf().versions[0]), "a");
		assert.equal((await runWork("hashFamily", { family: L })).state, "ok");
	});
	it("a saved lesson always gets its answer, also when other work fills the queue during the save", async () => {
		const queue = () => (globalThis as unknown as { __lhSyncWork: { line: Promise<unknown>; waits: number } }).__lhSyncWork;
		await runWork("hashFamily", { family: L });
		const others: Promise<unknown>[] = [];
		const fill = () => { while (queue().waits < 16) others.push(runWork("hashFamily", { family: P })); };
		const answer = post(L, body(version([user("a")])));
		while (queue().waits === 0) await new Promise((resolve) => setImmediate(resolve));
		void queue().line.then(fill);
		fill();
		assert.equal((await answer).status, 200);
		await Promise.all(others);
		assert.equal(queue().waits, 0, "no place stays taken");
	});
	it("a disk with little free place gets no new data", async () => {
		const real = fs.statfsSync;
		(fs as { statfsSync: unknown }).statfsSync = () => ({ bavail: 100, bsize: 4096 });
		(await import("node:module")).syncBuiltinESMExports();
		try {
			const answers = [await post(L, body(version([user("a")]))), await putImage(png(1).id, png(1).bytes)];
			assert.deepEqual(answers.map((answer) => [answer.status, answer.json.code]), [[507, "disk-full"], [507, "disk-full"]]);
			assert.equal((await manifest()).status, 200, "a phone can still get lessons");
		} finally {
			(fs as { statfsSync: unknown }).statfsSync = real;
			(await import("node:module")).syncBuiltinESMExports();
		}
	});
});

describe("a lesson to a phone", () => {
	it("has the hashes, the delete records and one version at a time", async () => {
		const versions = [version([user("a"), user("b")], { sideChats: [thread("s1", "a", ["one"])] }), version([user("a"), user("c")])];
		save(L, ...versions);
		await post(L, body(null, [record("d1", ["zz"])]));
		const first = (await get(L)).json;
		assert.deepEqual([first.hash, first.keys, first.deletes.map((item: { id: string }) => item.id)], [familyHash(familyOf()), familyOf().versions.map(trashKey), ["d1"]]);
		const all = await Promise.all(first.keys.map(async (key: string) => (await get(L, key)).json.version));
		assert.deepEqual([all[0], all.map((item: { key: string }) => item.key)], [first.version, first.keys]);
		const parsed = parseFamily({ versions: all.map((item: { lesson: unknown }) => item.lesson), deletes: first.deletes }, L, "computer");
		assert.deepEqual(parsed.versions.map(idsOf).sort(), ["a b", "a c"]);
	});
	it("no Trash travels, and an unknown lesson or version gets 404", async () => {
		const mine = version([user("a"), user("SECRET")]);
		save(L, mine);
		await post(L, body(null, [record("d1", ["a", "SECRET"])]));
		const answer = await get(L);
		assert.deepEqual([answer.status, answer.json.keys, answer.json.version], [200, [], null]);
		assert.ok(!JSON.stringify(answer.json).includes("text SECRET"));
		assert.deepEqual([(await get(L, trashKey(mine))).status, (await get(P)).status, (await get(L, "x")).status], [404, 404, 400]);
	});
	it("an old error of a provider leaves only with the fixed text, in each message", async () => {
		const raw = '401 {"error":{"message":"Incorrect API key provided: sk-proj-SECRET0123456789abcdef"}}';
		const failure = (id: string, extra: object, text = raw) => result(id, "c1", "research", text, extra);
		const messages = [
			user("a"), reply("b", [call("c1", "research", {})], "toolUse"),
			failure("t1", { isError: true, details: { error: raw, tries: [{ message: raw }], callId: "call_SECRETfree0123456789abcdef0123456789" } }),
			failure("t2", { details: { error: raw, result: { brief: `Research failed: ${raw}`, sources: [] } } }, `Research failed: ${raw}`),
			failure("t3", { isError: true, details: null }, "The file is not there."),
			failure("t4", { details: { code: 7 } }, "A good result about the error 401."),
			failure("t5", { details: { failure: raw, message: raw } }, "A good result."),
			failure("t6", { details: { message: "Three files changed.", failure: "none" }, nestedCalls: { n1: { name: "read", result: raw } } }, "A good result."),
			custom("s", "subagent-steer", `Research failed: ${raw}`, { jobId: "job_x", kind: "research", toolCallId: "c1", result: { brief: `Research failed: ${raw}`, sources: [] } }),
			custom("f", "subagent-abort", `Background job recovery or delivery failed: ${raw}. Continue.`, { jobId: "job_y", kind: "research", toolCallId: "c1", failure: raw }),
			{ ...reply("z", [], "error"), errorMessage: raw, rawStopReason: raw } as never,
		];
		save(L, version(messages));
		const sent = (await get(L)).json.version.lesson.messages as { id: string; content: { text: string }[]; details: unknown }[];
		assert.equal(sent.length, messages.length);
		for (const message of sent) assert.ok(!JSON.stringify(message).includes("sk-proj-SECRET"), message.id);
		const [, , first, , third, fourth] = sent;
		assert.match(first!.content[0]!.text, /refused your API key/);
		assert.equal((first!.details as { callId: string }).callId, "call_SECRETfree0123456789abcdef0123456789", "an id stays");
		assert.deepEqual([third!.content[0]!.text, fourth!.content[0]!.text, fourth!.details], ["The file is not there.", "A good result about the error 401.", { code: 7 }]);
		assert.deepEqual([sent[7]!.details, "nestedCalls" in sent[7]!, "rawStopReason" in sent.at(-1)!], [{ message: "Three files changed.", failure: "none" }, false, false]);
		assert.ok(JSON.stringify(chatStore.getChat(L)!.messages[2]).includes("sk-proj-SECRET"), "the lesson of the computer does not change");
		const back = await post(L, body(version(sent as never)));
		assert.deepEqual([back.status, back.json.knownIds?.length], [200, messages.length], JSON.stringify(back.json));
		assert.equal(familyOf().otherTexts.length, 0, "the clean text is no other text");
	});
	it("the lesson that the phone reads is the one of the disk, also after a change", async () => {
		save(L, version([user("a")]));
		const before = (await get(L)).json;
		save(L, version([user("a"), user("b")]));
		const next = (await get(L)).json;
		assert.notEqual(next.hash, before.hash);
		assert.equal(idsOf(next.version.lesson), "a b");
	});
});

describe("the pictures of a lesson", () => {
	it("a picture with a very large width or height is refused, also when its file is small", async () => {
		const sized = (width: number, height: number) => {
			const bytes = Buffer.from(png(3).bytes);
			bytes.writeUInt32BE(width, 16);
			bytes.writeUInt32BE(height, 20);
			return { id: createHash("sha256").update(bytes).digest("hex"), bytes: new Uint8Array(bytes) };
		};
		for (const [width, height, status] of [[60_000, 60_000, 400], [8193, 1, 400], [1, 8193, 400], [8000, 2001, 400], [0, 5, 400], [8000, 2000, 200]] as const) {
			const { id, bytes } = sized(width, height);
			const answer = await putImage(id, bytes);
			assert.deepEqual([answer.status, answer.json.code], [status, status === 200 ? undefined : "bad-picture"], `${width} x ${height}`);
		}
	});
	const picture = (id: string, mimeType = "image/png") => ({ type: "image", mimeType, sha256: id });
	/** The body of a phone: the picture is only its id. */
	const withPicture = (id: string, extra: object = {}, mimeType?: string) => ({ ...body(version([user("a")])), versions: [{ ...(body(version([user("a")])) as { versions: object[] }).versions[0], messages: [{ ...user("a"), content: [picture(id, mimeType)] }] }], ...extra });
	const waiting = () => (fs.existsSync(path.join(root, "sync", "pictures")) ? fs.readdirSync(path.join(root, "sync", "pictures")) : []);
	const content = () => familyOf().versions[0]!.messages[0]!.content as { data?: string; sha256?: string }[];

	it("a missing picture gets the list, and then the lesson takes it", async () => {
		const one = png(1);
		const refused = await post(L, withPicture(one.id));
		assert.deepEqual([refused.status, refused.json.code, refused.json.missing, syncStore.knowsFamily(L)], [409, "images-missing", [one.id], false]);
		assert.deepEqual([(await putImage(one.id, one.bytes)).status, (await putImage(one.id, one.bytes)).status], [200, 200]);
		assert.equal((await post(L, withPicture(one.id))).status, 200);
		assert.deepEqual([content()[0]!.data, waiting()], [one.data, []]);
		const sent = await getImage(one.id, L);
		assert.deepEqual([sent.status, sent.type, Buffer.from(sent.bytes).toString("base64")], [200, "image/png", one.data]);
		assert.ok(!JSON.stringify((await get(L)).json).includes(one.data), "the lesson has only the id");
		assert.equal((await post(L, withPicture(one.id))).status, 200, "a known message needs no picture");
	});
	it("a picture that the phone lost does not stop the lesson, and it can come later", async () => {
		const one = png(2);
		assert.equal((await post(L, withPicture(one.id, { unavailable: [one.id] }))).status, 200);
		assert.equal(content()[0]!.data, undefined);
		const { hash } = (await get(L)).json;
		await putImage(one.id, one.bytes);
		assert.equal((await post(L, withPicture(one.id))).status, 200);
		assert.deepEqual([content()[0]!.data, (await get(L)).json.hash], [one.data, hash]);
	});
	it("the id and the type come from the bytes", async () => {
		const one = png(3);
		assert.equal((await putImage(png(4).id, one.bytes)).json.code, "bad-picture");
		const text = Buffer.from("<svg onload=alert(1)>");
		assert.equal((await putImage(createHash("sha256").update(text).digest("hex"), text)).json.code, "bad-picture");
		assert.deepEqual([(await putImage("../../x", one.bytes)).json.code, (await putImage(one.id, new Uint8Array(2 * 1024 * 1024 + 1))).status, waiting()], ["bad-id", 413, []]);
		await putImage(one.id, one.bytes);
		assert.equal((await post(L, withPicture(one.id, {}, "image/gif"))).json.code, "images-missing", "a false type");
	});
	it("a snapshot of a page takes its picture the same way", async () => {
		const one = png(5);
		const sent = body(version([user("a")]));
		const versions = [{ ...(sent as { versions: object[] }).versions[0], imageSnapshots: { [one.id]: { mimeType: "image/png", data: "", width: 60_000, height: -1 } } }];
		const refused = await post(L, { ...sent, versions });
		if (refused.status === 400) assert.fail(JSON.stringify(refused.json));
		assert.deepEqual(refused.json.missing, [one.id]);
		await putImage(one.id, one.bytes);
		assert.equal((await post(L, { ...sent, versions })).status, 200);
		assert.equal(familyOf().versions[0]!.imageSnapshots?.[one.id]?.data, one.data);
		assert.deepEqual([familyOf().versions[0]!.imageSnapshots?.[one.id]?.width, familyOf().versions[0]!.imageSnapshots?.[one.id]?.height], [1, 1], "the size comes from the bytes");
	});
	it("a picture that no lesson takes goes away after a day, and the folder has a limit", async () => {
		const one = png(6);
		await putImage(one.id, one.bytes);
		syncStore.cleanFolders();
		assert.equal(waiting().length, 1);
		const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
		fs.utimesSync(path.join(root, "sync", "pictures", one.id), old, old);
		syncStore.cleanFolders();
		assert.equal(waiting().length, 0);
		await putImage(one.id, one.bytes);
		const { ftruncateSync, openSync, closeSync } = fs;
		const file = openSync(path.join(root, "sync", "pictures", "a".repeat(64)), "w");
		ftruncateSync(file, 200 * 1024 * 1024);
		closeSync(file);
		assert.deepEqual([(await putImage(png(7).id, png(7).bytes)).json.code, (await putImage(one.id, one.bytes)).status], ["try-later", 200]);
	});
});
