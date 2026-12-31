/** "Remove device" and the practice lines of another device (ADR 0005, S4). */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { LhMessage } from "@orbitutor/core/native-messages";
import type { CompletedEvent, PracticeEvent, ReviewEvent } from "@orbitutor/core/practice-ledger";
import { newFamily, type SyncVersion } from "@orbitutor/core/sync/index";
import { call, DAY_MS, iso, reply, result, user, version } from "./helpers/sync-records.ts";
import { stopAfter, withoutDiskSync } from "./helpers/sync-disk.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-remove-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
const { body, familyOf, getShared, L, manifest, OTHER_PHONE, P, PHONE, png, post, postShared, putImage, record, teach, wipe } = await import("./helpers/sync-service.ts");
const { stores } = await import("../src/server/stores.ts");
const { persistTurn } = await import("../src/server/turn-service.ts");
const { ensurePracticeBackfill } = await import("../src/server/practice.ts");
const { addPracticeLines, finishPractice, saveMark } = await import("../src/server/sync/practice-marks.ts");
const { continueRemovals, devicesWithToken, removeDevice } = await import("../src/server/sync/remove-device.ts");
const { startTrash } = await import("../src/server/trash.ts");
const { endWork } = await import("../src/server/sync/run-work.ts");
const { PRACTICE_LEDGER_FILE } = await import("../src/store/practice-reviews.ts");
const { chatStore, practiceReviewStore, syncStore } = stores;

withoutDiskSync();
const restart = () => { delete (globalThis as Record<string, unknown>).__lhRemovedDevices; };
beforeEach(() => { wipe(root); restart(); });
after(() => {
	endWork();
	fs.rmSync(root, { recursive: true, force: true });
});

const T0 = Date.now() - 40 * DAY_MS;
const tree = { nodes: ["a", "b", "c", "d"].map((id) => ({ id, title: id })), edges: [], version: 1 } as never;
const save = (id: string, ...versions: SyncVersion[]) => syncStore.updateFamily(id, () => newFamily(id, versions));
const lines = () => practiceReviewStore.readEvents().filter((line): line is CompletedEvent | ReviewEvent => line.type !== "backfill");
const completed = () => lines().filter((line) => line.type === "completed").map((line) => [line.stepId, line.device]);
const reviews = () => lines().filter((line) => line.type === "review").map((line) => [(line as ReviewEvent).grade, line.device]);
const marks = () => { const dir = path.join(root, "sync", "practice"); return fs.existsSync(dir) ? fs.readdirSync(dir) : []; };
const none = () => undefined;
const quiet = async <V>(work: () => Promise<V> | V): Promise<V> => {
	const { error } = console;
	console.error = none;
	try { return await work(); } finally { console.error = error; }
};
/** A turn of the learner that adds these messages. */
const turn = (id: string, added: LhMessage[]) => persistTurn(chatStore, id, 0, added as never, false, practiceReviewStore);

describe("the practice lines of another device", () => {
	const solve = (k: number, outcome: string): LhMessage[] => [
		{ ...reply(`p${k}`, [call(`t${k}`, "problem", { step: "a", statement: "S", mode: "recall", modelSolution: "M" })]), timestamp: T0 + k * 1000 } as LhMessage, result(`r${k}`, `t${k}`, "problem", "ok"),
		{ ...reply(`c${k}`, [call(`e${k}`, "conclude", { outcome })]), timestamp: T0 + k * 1000 + 1 } as LhMessage, result(`s${k}`, `e${k}`, "conclude", "ok"),
	];
	it("the next turn of the learner does not save a result of the phone as an own one", async () => {
		save(L, version([teach("a", "a", T0)], { tree }));
		await post(L, body(version([teach("a", "a", T0), teach("b", "b", T0 + 1000)])));
		assert.deepEqual(completed(), [["a", PHONE]]);
		fs.rmSync(PRACTICE_LEDGER_FILE);
		practiceReviewStore.appendEvents([{ type: "backfill", version: 1, at: iso(T0) }]);
		turn(L, [user("own"), teach("c", "c", T0 + 2000)]);
		assert.deepEqual(completed(), [["a", undefined]], "the step that this computer taught, and not the one of the phone");
	});
	it("the first practice start does not save them as own ones", () => {
		save(L, version([teach("a", "a", T0), { ...teach("b", "b", T0 + 1000), received: true } as LhMessage, teach("c", "c", T0 + 2000)], { tree }));
		ensurePracticeBackfill(practiceReviewStore, chatStore);
		assert.deepEqual(completed(), [["a", undefined]]);
	});
	it("an own completion also gets its line when the phone has one", () => {
		practiceReviewStore.appendEvents([{ type: "backfill", version: 1, at: iso(T0) }, { type: "completed", lessonChatId: L, stepId: "a", at: iso(T0), device: PHONE }]);
		save(L, version([teach("a", "a", T0)], { tree }));
		turn(L, [teach("b", "b", T0 + 1000)]);
		assert.deepEqual(completed(), [["a", PHONE], ["a", undefined]]);
	});
	it("the grade of a problem that the phone ended is not a grade of the learner here", () => {
		practiceReviewStore.appendEvents([{ type: "backfill", version: 1, at: iso(T0) }, { type: "review", lessonChatId: L, stepId: "a", practiceChatId: P, grade: "again", at: iso(T0), device: PHONE }]);
		save(P, version(solve(1, "surrendered").map((message) => ({ ...message, received: true }) as LhMessage), { kind: "practice", practiceSource: { lessonChatId: L, stepIds: ["a"] } }));
		turn(P, [user("own")]);
		assert.deepEqual(reviews(), [["again", PHONE]]);
		turn(P, solve(2, "solved"));
		assert.deepEqual(reviews(), [["again", PHONE], ["good", undefined]]);
	});
	it("a result of the phone for a failed call of this computer makes no own line", async () => {
		practiceReviewStore.appendEvents([{ type: "backfill", version: 1, at: iso(T0) }]);
		const failed = solve(1, "solved").map((message) => (message.role === "toolResult" && message.toolCallId === "e1" ? { ...message, isError: true } : message)) as LhMessage[];
		const session = { kind: "practice" as const, practiceSource: { lessonChatId: L, stepIds: ["a"] } };
		save(P, version(failed, session));
		const own = [...familyOf(P).versions[0]!.messages];
		assert.equal((await post(P, body(version([...own, result("good", "e1", "conclude", "ok")], session)))).status, 200);
		turn(P, [user("own")]);
		assert.deepEqual(reviews().filter(([, device]) => device === undefined), []);
	});
	it("a call id of this computer in a message of the phone does not change the step of an own result", async () => {
		practiceReviewStore.appendEvents([{ type: "backfill", version: 1, at: iso(T0) }]);
		const [, , conclude, concluded] = solve(1, "solved") as [LhMessage, LhMessage, LhMessage, LhMessage];
		const problem = (step: string) => call(`t_${step}`, "problem", { statement: "S", mode: "recall", modelSolution: "M", step });
		const theirs = [
			{ ...reply("x1", [problem("b")]), timestamp: T0, received: true } as LhMessage, { ...result("x2", "t_b", "problem", "ok"), received: true } as LhMessage,
			{ ...reply("x3", [call("e1", "conclude", { outcome: "solved" })]), timestamp: T0, received: true } as LhMessage,
		];
		save(P, version([...theirs, { ...reply("x4", [problem("a")]), timestamp: T0 } as LhMessage, result("x5", "t_a", "problem", "ok"), conclude, concluded], { kind: "practice", practiceSource: { lessonChatId: L, stepIds: ["a", "b"] } }));
		turn(P, [user("own")]);
		assert.deepEqual(lines().map((line) => [line.stepId, line.device]), [["a", undefined]]);
	});
	it("an own result with no line yet gets an own line when the phone sends the lesson", async () => {
		practiceReviewStore.appendEvents([{ type: "backfill", version: 1, at: iso(T0) }]);
		const own = [teach("a", "a", T0), teach("b", "b", T0 + 1000)];
		save(L, version(own, { tree }));
		await post(L, body(version([...own, teach("c", "c", T0 + 2000)])));
		assert.deepEqual(completed(), [["a", undefined], ["b", PHONE]]);
		const session = { kind: "practice" as const, practiceSource: { lessonChatId: L, stepIds: ["a"] } };
		save(P, version(solve(1, "solved"), session));
		await post(P, body(version([...solve(1, "solved"), ...solve(2, "surrendered")], session)));
		assert.deepEqual(reviews(), [["good", undefined], ["again", PHONE]]);
		await removeDevice(PHONE, none);
		assert.deepEqual([completed(), reviews()], [[["a", undefined]], [["good", undefined]]]);
	});
	it("a step id of more than 200 characters gives no line", async () => {
		const long = "s".repeat(201);
		save(L, version([teach("a", long, T0)], { tree: { nodes: [long, "b", "c"].map((id) => ({ id, title: "x" })), edges: [], version: 1 } as never }));
		practiceReviewStore.appendEvents([{ type: "backfill", version: 1, at: iso(T0) }]);
		await post(L, body(version([teach("a", long, T0), teach("b", "b", T0 + 1000), teach("c", "c", T0 + 2000)])));
		assert.deepEqual(completed(), [["b", PHONE]]);
	});
});

/**
 * Only the work of this computer makes a line with no device. The phone sends own
 * messages of the learner with other ones around them, in another sequence, or
 * with parts left out. The three paths have the same rule.
 */
describe("what a phone sends makes no own practice line", () => {
	const at = (message: LhMessage, k: number, extra: object = {}) => ({ ...message, timestamp: T0 + k * 1000, ...extra }) as LhMessage;
	const pose = (k: number, step: string, callId = `t${k}`) => [
		at(reply(`p${k}`, [call(callId, "problem", { statement: "S", mode: "recall", modelSolution: "M", step })]), k), result(`r${k}`, callId, "problem", "ok", { details: null }),
	];
	/** `of` is the problem that the tool names in its result. An older app saved null. */
	const end = (k: number, outcome: string, of?: string) => [
		at(reply(`c${k}`, [call(`e${k}`, "conclude", { outcome })]), k), result(`s${k}`, `e${k}`, "conclude", "ok", { details: of ? { problemCallId: of } : null }),
	];
	const plan = (...ids: string[]) => result("pl", "cpl", "plan_init", "{}", { details: { ok: true, tree: { nodes: ids.map((id) => ({ id, title: id })), edges: [], version: 1 } } });
	const lesson = (...messages: LhMessage[]) => version(messages, { tree });
	const session = (...messages: LhMessage[]) => version(messages, { kind: "practice", practiceSource: { lessonChatId: L, stepIds: ["a", "b", "c"] } });
	const [a, b, c] = [teach("a", "a", T0), teach("b", "b", T0 + 1000), teach("c", "c", T0 + 2000)];
	const refused = [teach("z", "z", T0 + 500), result("z-r", "c-z", "quiz", "no such step", { isError: true })];
	const first = [...pose(1, "a"), ...end(2, "solved", "t1")];
	const second = [...pose(3, "b"), ...end(4, "surrendered", "t3")];
	const third = [...pose(5, "c"), ...end(6, "surrendered", "t5")];
	const cases: Record<string, { id: string; own: SyncVersion[]; sent: SyncVersion; right: string[] }> = {
		"a step of the phone between two own steps": { id: L, own: [lesson(a, b)], sent: lesson(a, teach("x", "c", T0 + 500), b, plan("a", "b", "c")), right: ["a"] },
		"the own steps in another sequence": { id: L, own: [lesson(a, b, c)], sent: lesson(c, b, a, plan("a", "b", "c")), right: ["a", "b"] },
		"a plan with a step that the app refused": { id: L, own: [lesson(a, ...refused, b)], sent: lesson(a, ...refused, b, plan("a", "z", "b")), right: ["a"] },
		"a problem of the phone before an own conclusion": { id: P, own: [session(...pose(1, "a"), ...end(2, "solved"))], sent: session(...pose(1, "a"), ...pose(9, "b"), ...end(2, "solved")), right: ["a good"] },
		"a problem of the phone with the id of an own call": { id: P, own: [session(...pose(1, "a"), ...end(2, "solved"))], sent: session(...pose(9, "b", "t1"), ...end(2, "solved")), right: ["a good"] },
		"an own conclusion before its problem": { id: P, own: [session(...pose(1, "a"), ...end(2, "solved"), ...pose(3, "b"))], sent: session(...pose(3, "b"), ...end(2, "solved")), right: ["a good"] },
		"an own problem with the conclusion of another one": { id: P, own: [session(...first, ...second)], sent: session(...first.slice(0, 2), ...second.slice(2)), right: ["a good", "b again"] },
		"a lesson of the learner that continues with a part of another version": { id: P, own: [session(...first, ...pose(3, "b")), session(...first, ...third)], sent: session(...first, ...pose(3, "b"), ...third.slice(2)), right: ["a good", "c again"] },
	};
	const ownLines = () => [...new Set(lines().filter((line) => line.device === undefined).map((line) => (line.type === "review" ? `${line.stepId} ${line.grade}` : line.stepId)))].sort();
	const forget = (...events: PracticeEvent[]) => {
		fs.rmSync(PRACTICE_LEDGER_FILE, { force: true });
		practiceReviewStore.appendEvents(events);
	};
	const isRead: PracticeEvent = { type: "backfill", version: 1, at: iso(T0) };
	const turnInEach = () => { for (const { id } of chatStore.listChats()) turn(id, [user(`next-${id}`)]); };
	for (const [name, { id, own, sent, right }] of Object.entries(cases)) {
		it(name, async () => {
			save(id, ...own);
			forget(isRead);
			turnInEach();
			assert.deepEqual(ownLines(), right, "the work of the learner");
			wipe(root);
			save(id, ...own);
			forget(isRead);
			assert.equal((await post(id, body(sent))).status, 200);
			const isRight = (path: string) => assert.deepEqual(ownLines().filter((line) => !right.includes(line)), [], path);
			assert.deepEqual(ownLines(), right, "the sync");
			forget();
			ensurePracticeBackfill(practiceReviewStore, chatStore);
			isRight("the first read of the old lessons");
			forget(isRead);
			turnInEach();
			isRight("the turn");
			forget();
			ensurePracticeBackfill(practiceReviewStore, chatStore);
			isRight("the first read after a turn");
			forget(isRead);
			assert.equal((await post(id, body({ ...sent, messages: [...familyOf(id).versions[0]!.messages.map(({ received: _received, ...message }) => message as LhMessage), user("more")] }))).status, 200);
			isRight("a sync after a turn");
		});
	}
	const HOUR = 3600;
	it("a clock that was wrong loses no own step", async () => {
		const taught = (id: string, k: number) => teach(id, id, T0 + k * 1000);
		for (const [ahead, now] of [[365 * 24 * HOUR + 40 * 24 * HOUR, Date.now()], [HOUR, T0 + 10_000]] as const) {
			wipe(root);
			save(L, lesson(taught("a", ahead)));
			forget(isRead);
			const { now: clock } = Date;
			Date.now = () => now;
			try {
				turn(L, [taught("b", 1)]);
				turn(L, [taught("c", 2)]);
			} finally { Date.now = clock; }
			assert.deepEqual(ownLines(), ["a", "b"], `${ahead} seconds ahead`);
		}
	});
	it("a clock that was wrong loses no own grade", () => {
		for (const ahead of [365 * 24 * HOUR + 40 * 24 * HOUR, HOUR]) {
			wipe(root);
			save(P, session(...pose(1, "a").map((message) => at(message, ahead))));
			forget(isRead);
			turn(P, end(2, "solved", "t1"));
			assert.deepEqual(ownLines(), ["a good"], `${ahead} seconds ahead`);
		}
		wipe(root);
		save(P, session(...pose(1, "a").map((message) => at(message, 400 * 24 * HOUR))));
		forget(isRead);
		turn(P, end(2, "solved"));
		assert.deepEqual(ownLines(), ["a good"], "an old conclusion with no name");
	});
	it("a grade with a time in the future gets the time of now", () => {
		save(P, session(...pose(1, "a")));
		forget(isRead);
		turn(P, end(400 * 24 * HOUR, "solved", "t1"));
		turn(P, [user("next")]);
		assert.deepEqual(ownLines(), ["a good"]);
		assert.equal(lines().length, 1);
		assert.ok(Math.abs(Date.parse(lines()[0]!.at) - Date.now()) < 60_000);
	});
	it("a version that the phone made of two own versions gives no own line before the learner continues it", async () => {
		save(L, lesson(a, b), lesson(a, c));
		forget(isRead);
		assert.equal((await post(L, body(lesson(b, c, plan("a", "b", "c"))))).status, 200);
		assert.equal(familyOf(L).versions.length, 3);
		assert.deepEqual(ownLines(), ["a"], "the sync");
		forget();
		ensurePracticeBackfill(practiceReviewStore, chatStore);
		assert.deepEqual(ownLines(), ["a"], "the first read of the old lessons");
		forget(isRead);
		for (const { id } of chatStore.listChats()) persistTurn(chatStore, id, 0, [], true, practiceReviewStore);
		assert.deepEqual(ownLines(), ["a"], "a turn that added nothing");
	});
	it("a practice of a copy of the lesson counts for the lesson, on each path", async () => {
		save(L, lesson(a, b), lesson(a, c));
		const copy = chatStore.listChats().find(({ id }) => id !== L)!.id;
		const practice = version([...pose(1, "a"), ...end(2, "solved")], { kind: "practice", practiceSource: { lessonChatId: copy, stepIds: ["a"] } });
		save(P, practice);
		const lessonsOf = () => lines().filter((line) => line.type === "review").map((line) => [line.lessonChatId, line.device]);
		forget(isRead);
		turn(P, [user("next")]);
		assert.deepEqual(lessonsOf(), [[L, undefined]]);
		await post(P, body({ ...practice, messages: [...practice.messages, user("next"), user("more")] }));
		assert.deepEqual(lessonsOf(), [[L, undefined]], "the sync finds the same line");
	});
	it("a lower grade of the phone does not stop an own line", async () => {
		save(P, session(...pose(1, "a"), ...end(2, "solved")));
		forget(isRead, { type: "review", lessonChatId: L, stepId: "a", practiceChatId: P, grade: "again", at: iso(T0), device: PHONE });
		await post(P, body(session(...pose(1, "a"), ...end(2, "solved"), user("more"))));
		assert.deepEqual(reviews(), [["again", PHONE], ["good", undefined]]);
	});
});

describe("\"Remove device\"", () => {
	const line = (stepId: string, device?: string): PracticeEvent => ({ type: "completed", lessonChatId: L, stepId, at: iso(T0), ...(device ? { device } : {}) });
	const blocked = "chat_mv27rrra_feff23b9";
	/** Practice lines, a delete record of an unknown lesson and a waiting mark of the phone. */
	const fill = async () => {
		practiceReviewStore.appendEvents([{ type: "backfill", version: 1, at: iso(T0) }, line("a"), line("b", PHONE), line("c", OTHER_PHONE)]);
		assert.equal((await post(blocked, body(null, [record("d1", ["x"], "delete-nodes", blocked)]))).status, 200);
		saveMark({ family: L, carrier: PHONE, now: Date.now() });
		saveMark({ family: L, carrier: OTHER_PHONE, now: Date.now() });
	};
	const carriers = () => marks().map((name) => (JSON.parse(fs.readFileSync(path.join(root, "sync", "practice", name), "utf8")) as { carrier: string }).carrier);
	const isClean = () => {
		assert.deepEqual([completed(), syncStore.readFamily(blocked).state, carriers()], [[["a", undefined], ["c", OTHER_PHONE]], "missing", [OTHER_PHONE]]);
	};
	const removals = path.join(root, "sync", "removing");
	const removalFiles = () => (fs.existsSync(removals) ? fs.readdirSync(removals).map((name) => path.join(removals, name)) : []);
	it("first the disk has the removal, then the token goes, then the data", async () => {
		await fill();
		const steps: unknown[] = [];
		assert.equal(await removeDevice(PHONE, async () => {
			restart();
			steps.push(devicesWithToken(), completed().length, (await manifest()).status, (await manifest(undefined, OTHER_PHONE)).status);
		}), true);
		assert.deepEqual(steps, [[PHONE], 3, 401, 200]);
		isClean();
		assert.deepEqual(devicesWithToken(), []);
	});
	it("a token that stays: the data goes, the phone stays refused also after a new start, and the next try ends it", async () => {
		await fill();
		await assert.rejects(removeDevice(PHONE, () => { throw new Error("the token file cannot change"); }), /token file/);
		restart();
		assert.deepEqual([devicesWithToken(), (await manifest()).status], [[PHONE], 401]);
		await continueRemovals();
		isClean();
		restart();
		assert.deepEqual([devicesWithToken(), (await postShared("graph", {})).status], [[PHONE], 401]);
		assert.equal(await removeDevice(PHONE, none), true);
		assert.deepEqual(devicesWithToken(), []);
	});
	it("the start of the app continues it after a stop", async (t) => {
		await fill();
		const { forgetPracticeLines } = syncStore;
		syncStore.forgetPracticeLines = () => { throw new Error("a disk error"); };
		assert.equal(await quiet(() => removeDevice(PHONE, none)), false);
		syncStore.forgetPracticeLines = forgetPracticeLines;
		restart();
		t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
		const stop = startTrash();
		t.mock.timers.tick(31_000);
		t.mock.timers.reset();
		for (let i = 0; i < 100 && removalFiles().length > 0; i++) await new Promise((resolve) => setTimeout(resolve, 20));
		stop();
		assert.deepEqual(completed(), [["a", undefined], ["c", OTHER_PHONE]]);
		assert.equal(syncStore.readFamily(blocked).state, "missing");
	});
	it("a request that runs during the removal saves nothing, also when the removal is done first", async () => {
		save(L, version([teach("a", "a", T0)], { tree }));
		await fill();
		const { id, bytes } = png(1);
		const requests = [
			post(L, body(version([teach("a", "a", T0), teach("b", "b", T0 + 1000)]))),
			postShared("graph", { nodes: [], chains: [], coverage: [], checkpoints: [], notes: [{ id: "src_0123456789ab", filePath: "a.md", importedAt: iso(T0) }] }),
			postShared("organization", { folders: [{ id: "folder_0b7a2c4e-1111-4222-8333-944445555666", createdAt: iso(T0), value: { name: "x", parentId: null, deleted: false }, change: 5, by: "phone" }], placements: [] }),
		];
		assert.equal(await removeDevice(PHONE, none), true);
		assert.deepEqual((await Promise.all(requests)).map((answer) => [answer.status, answer.json.code]), requests.map(() => [401, "not-paired"]));
		assert.deepEqual([familyOf().versions[0]!.messages.length, stores.graphStore.readSources(), stores.sourceOrganizationStore.read().folders], [1, [], []]);
		assert.equal((await putImage(id, bytes)).status, 401);
		isClean();
	});
	it("a waiting mark of the phone gives no line during the removal", async () => {
		save(L, version([teach("a", "a", T0), { ...teach("b", "b", T0 + 1000), received: true } as LhMessage], { tree }));
		await fill();
		const [ended] = await Promise.all([removeDevice(PHONE, none), quiet(finishPractice)]);
		assert.equal(ended, true);
		assert.equal(completed().some(([, device]) => device === PHONE), false);
	});
	it("an error in one lesson: the removal is not done, and the next start ends it", async () => {
		await fill();
		const { forgetDevice } = syncStore;
		syncStore.forgetDevice = async () => 1;
		assert.equal(await removeDevice(PHONE, none), false);
		syncStore.forgetDevice = forgetDevice;
		assert.equal(removalFiles().length, 1);
		await continueRemovals();
		isClean();
		assert.deepEqual(removalFiles(), []);
	});
	it("the practice results of a lesson that was saved before the removal do not come after it", async () => {
		save(L, version([teach("a", "a", T0), { ...teach("b", "b", T0 + 1000), received: true } as LhMessage], { tree }));
		await removeDevice(PHONE, none);
		await assert.rejects(addPracticeLines({ family: L, newIds: [], carrier: PHONE, now: Date.now() }, null), { code: "not-paired" });
		assert.deepEqual(completed(), []);
	});
	it("the lessons, the ideas and a broken line of the ledger stay", async () => {
		await post(L, body(version([user("a")])));
		await fill();
		fs.appendFileSync(PRACTICE_LEDGER_FILE, "{ broken\n");
		assert.equal(await removeDevice(PHONE, none), true);
		assert.ok(fs.readFileSync(PRACTICE_LEDGER_FILE, "utf8").includes("{ broken\n"));
		assert.equal(fs.statSync(PRACTICE_LEDGER_FILE).mode & 0o777, 0o600);
		assert.equal(familyOf().versions.length, 1);
	});
	it("the manifest shows the new ledger after it", async () => {
		await fill();
		const before = (await manifest(undefined, OTHER_PHONE)).json.practice.hash;
		await removeDevice(PHONE, none);
		assert.notEqual((await manifest(undefined, OTHER_PHONE)).json.practice.hash, before);
		assert.deepEqual((await getShared("practice", OTHER_PHONE)).json.map((item: CompletedEvent) => item.stepId), ["a", "c"]);
	});
	it("a stop after each change of a file: the ledger keeps the own lines, and the next start ends the removal", async () => {
		for (let steps = 0, isDone = false; !isDone; steps++) {
			wipe(root);
			restart();
			practiceReviewStore.appendEvents([line("a"), line("b", PHONE)]);
			isDone = stopAfter(steps, () => syncStore.forgetPracticeLines(PHONE), true);
			assert.ok(completed().some(([step]) => step === "a"), `${steps} steps`);
			syncStore.forgetPracticeLines(PHONE);
			assert.deepEqual(completed(), [["a", undefined]]);
		}
	});
	it("a damaged record of a removal: the app refuses that phone and no other one, and the next start ends the removal", async () => {
		for (const text of ["{ damaged", "", "null", "[]", '{"hasToken":7}']) {
			wipe(root);
			restart();
			await fill();
			await assert.rejects(removeDevice(PHONE, () => { throw new Error("a stop"); }), /a stop/);
			const damage = () => { for (const file of removalFiles()) fs.writeFileSync(file, text); };
			damage();
			restart();
			assert.deepEqual([(await manifest()).status, (await manifest(undefined, OTHER_PHONE)).status], [401, 200], text);
			assert.deepEqual(devicesWithToken(), [PHONE], "its token can still be there");
			await continueRemovals();
			isClean();
			restart();
			assert.equal((await manifest()).status, 401, "until the token is gone");
			damage();
			assert.equal(await removeDevice(PHONE, none), true);
			assert.deepEqual([devicesWithToken(), removalFiles()], [[], []]);
		}
	});
	it("a record that the app cannot read: its token can still be there, and the other removals continue", async () => {
		await fill();
		await assert.rejects(removeDevice(PHONE, () => { throw new Error("a stop"); }), /a stop/);
		fs.mkdirSync(path.join(removals, `${OTHER_PHONE}.json`));
		restart();
		await quiet(async () => {
			assert.deepEqual([(await manifest()).status, (await manifest(undefined, OTHER_PHONE)).status], [401, 401]);
			assert.deepEqual(devicesWithToken(), [PHONE, OTHER_PHONE].sort());
			await continueRemovals();
			assert.deepEqual(completed(), [["a", undefined]]);
			assert.equal(await removeDevice(PHONE, none), true);
			assert.deepEqual(devicesWithToken(), [OTHER_PHONE]);
		});
	});
	it("a strange file beside the records stops no phone, and an id of another form starts no removal", async () => {
		await assert.rejects(removeDevice(PHONE, () => { throw new Error("a stop"); }));
		const dir = path.dirname(removalFiles()[0]!);
		for (const name of [".DS_Store", `${OTHER_PHONE}.json.tmp-1`, "x.json"]) fs.writeFileSync(path.join(dir, name), "");
		restart();
		assert.deepEqual([(await manifest(undefined, OTHER_PHONE)).status, devicesWithToken()], [200, [PHONE]]);
		await assert.rejects(removeDevice("../x", none), /not the id of a device/);
	});
});
