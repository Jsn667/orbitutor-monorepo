/**
 * Practice on this phone with no computer (ADR 0005, slice S8): the ledger, the
 * rings, the due list, the start from plan steps and the count of the steps.
 */
import { readPracticeDue } from "@/lib/practice-due";
import { loadStepStrength } from "@/lib/practice-steps";
import { startStepPractice } from "@/lib/practice-start";
import { OpeningPrompts } from "@/lib/sessions";
import { readStudySummary } from "@/lib/study-api";
import { describePracticeError } from "@/lib/user-error";
import { SoloRefusal } from "@/solo/solo-refusal";

import { makeTestStore } from "../helpers/local-store";
import { call, say } from "../helpers/scripted-engine";
import { learner, soloApp, taught, teacher, TREE } from "../helpers/solo-app";
import { body, dump, FAMILY, MAC, users, version } from "../helpers/sync-records";

const DAY = 24 * 60 * 60 * 1000;
const PROBLEM = { statement: "Why?", mode: "recall", modelSolution: "Because.", step: "a" };
const conclude = (outcome: string) =>
	call("conclude", { outcome, verdict: "Fine.", rung: null, missClass: null, retest: false });

let store: ReturnType<typeof makeTestStore>;
let warn: jest.SpyInstance;
beforeEach(() => {
	store = makeTestStore();
	warn = jest.spyOn(console, "warn").mockImplementation(() => {});
	jest.spyOn(console, "error").mockImplementation(() => {});
	jest.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
	jest.restoreAllMocks();
	store.close();
});

function lesson(at = Date.now() - 3 * DAY, title = "Tides"): string {
	const { id } = store.chats.createChat(title);
	store.chats.saveTree(id, TREE);
	store.chats.saveMessages(id, taught(at));
	return id;
}
const lines = (type: string) => store.sync.practice.readEvents().filter((e) => e.type === type);
const problemOf = async (a: ReturnType<typeof soloApp>, id: string) => {
	const reply = (await a.messages(id)).findLast((m) => m.role === "assistant");
	const block = reply?.role === "assistant" && reply.content.find((b) => b.type === "toolCall");
	return block && block.type === "toolCall" ? block.id : "";
};
const titleOf = (id: string) => TREE.nodes.find((n) => n.id === id)!.title;
const start = (
	a: ReturnType<typeof soloApp>,
	lessonChatId: string,
	stepIds: string[],
	max?: number,
) =>
	startStepPractice(
		a.fetch,
		{ lessonChatId, stepIds, ...(max === undefined ? {} : { maxProblems: max }) },
		stepIds.map(titleOf),
		new OpeningPrompts(),
	);

it("a turn that moves past a step writes one completed line, and the ring shows", async () => {
	const at = Date.now() - 60_000;
	const { id } = store.chats.createChat("Tides");
	store.chats.saveTree(id, TREE);
	// The probe of this lesson ended, so the teacher answers.
	const done = call("probe_done", { assessment: { strands: [] } }) as { id: string };
	store.chats.saveMessages(id, [
		learner("u1", at),
		{ ...teacher("p1", at)[0]!, stopReason: "toolUse", content: [done] } as never,
		{
			...{ id: "p2", role: "toolResult", toolName: "probe_done", isError: false, timestamp: at },
			...{ toolCallId: done.id, content: [{ type: "text", text: "ok" }] },
		} as never,
		...teacher("t1", at, "a"),
		...teacher("t0", at),
	]);
	const quiz = (nodeId: string) =>
		call("quiz", {
			question: "Why?",
			options: [
				{ label: "One", value: "a" },
				{ label: "Two", value: "b" },
			],
			explanation: "Because.",
			correctAnswer: "a",
			type: "check",
			nodeId,
		});
	const a = soloApp(store, [[quiz("b")], [say("Good.")]]);
	expect(lines("completed")).toEqual([]);
	await a.send(id, { type: "text", text: "Go on" });
	await a.settled(id);
	expect(lines("completed")).toEqual([expect.objectContaining({ lessonChatId: id, stepId: "a" })]);
	expect(lines("completed")[0]).not.toHaveProperty("device");
	const strength = await loadStepStrength(a.fetch, id);
	expect(strength.error).toBeNull();
	expect([...strength.views.keys()]).toEqual(["a"]);
	expect(strength.views.get("a")).toMatchObject({ level: "new", sessions: 0 });
});

it("the first read adds the older lessons one time, and the due list has their steps", async () => {
	const old = lesson(Date.now() - 5 * DAY, "Old");
	const newer = lesson(Date.now() - 2 * DAY, "Newer");
	const a = soloApp(store);
	const due = await readPracticeDue(a.fetch);
	expect(due.map((s) => [s.lessonChatId, s.lessonTitle, s.stepId, s.stepTitle])).toEqual([
		[old, "Old", "a", "Alpha"],
		[newer, "Newer", "a", "Alpha"],
	]);
	const before = dump(store);
	await readPracticeDue(a.fetch);
	await loadStepStrength(a.fetch, old);
	expect(dump(store)).toEqual(before);
	expect(lines("backfill")).toHaveLength(1);
});

it("a broken lesson stops neither the first read nor the due list", async () => {
	const good = lesson();
	const broken = lesson();
	store.db.run("UPDATE messages SET json = 'x' WHERE chat_id = ?", broken);
	const due = await readPracticeDue(soloApp(store).fetch);
	expect(due.map((s) => s.lessonChatId)).toEqual([good]);
	expect(warn).toHaveBeenCalled();
});

describe("the due list reads no messages and no pictures", () => {
	const broken = (id: string) =>
		store.db.run("UPDATE messages SET json = 'x' WHERE chat_id = ?", id);

	it("reads only the list row and the plan", async () => {
		const id = lesson();
		const a = soloApp(store);
		await readPracticeDue(a.fetch); // the first read adds the older lessons
		const all = jest.spyOn(store.db, "all");
		const first = jest.spyOn(store.db, "first");
		expect((await readPracticeDue(a.fetch)).map((s) => s.lessonChatId)).toEqual([id]);
		const asked = [...all.mock.calls, ...first.mock.calls].map(([source]) => source);
		expect(asked.filter((source) => /messages|images/.test(source))).toEqual([]);
	});

	it("a lesson with broken messages shows, and its practice says why it cannot start", async () => {
		const id = lesson();
		const a = soloApp(store);
		await readPracticeDue(a.fetch);
		broken(id);
		expect((await readPracticeDue(a.fetch)).map((s) => s.lessonChatId)).toEqual([id]);
		const before = dump(store);
		const said = await start(a, id, ["a"]).catch((e: unknown) => describePracticeError(e));
		expect(said).toBe(
			"This phone cannot read this session, so it did not change it. The session stays in your list.",
		);
		expect(dump(store)).toEqual(before);
	});

	it.each(['{"nodes":5}', '{"nodes":[null]}'])(
		"a plan with a bad shape hides only its lesson: %s",
		async (plan) => {
			const [bad, good] = [lesson(), lesson()];
			const a = soloApp(store);
			await readPracticeDue(a.fetch);
			store.db.run("UPDATE chats SET tree_json = ? WHERE id = ?", plan, bad);
			expect((await readPracticeDue(a.fetch)).map((s) => s.lessonChatId)).toEqual([good]);
		},
	);

	it("a lesson with a broken plan and a lesson of a newer app do not show", async () => {
		const [plan, newer, good] = [lesson(), lesson(), lesson()];
		const a = soloApp(store);
		await readPracticeDue(a.fetch);
		store.db.run("UPDATE chats SET tree_json = 'x' WHERE id = ?", plan);
		store.db.run("UPDATE chats SET version = 99 WHERE id = ?", newer);
		expect((await readPracticeDue(a.fetch)).map((s) => s.lessonChatId)).toEqual([good]);
		const said = await start(a, newer, ["a"]).catch((e: unknown) => describePracticeError(e));
		expect(said).toBe(
			"A newer version of OrbiTutor saved this session. Update OrbiTutor on this phone.",
		);
	});
});

it("practices a step: the session, its limit, the review line and the new strength", async () => {
	const id = lesson();
	const a = soloApp(store, [[call("problem", PROBLEM)], [conclude("solved")], [say("Well done.")]]);
	const practice = await start(a, id, ["a"], 1);
	const record = store.chats.getChat(practice)!;
	expect(record).toMatchObject({
		kind: "practice",
		practiceSource: { lessonChatId: id, stepIds: ["a"], maxProblems: 1 },
	});
	expect(JSON.stringify(record.messages)).toContain("Text of t1");
	// The names of the learner are quoted data for the model (the rule of the desktop).
	expect(record.messages[0]).toMatchObject({
		content: expect.stringMatching(/from the lesson "Tides"[^]*- \[a\] "Alpha"/),
	});
	expect(record.messages.map((m) => m.madeOn)).toEqual(["phone"]);
	// A practice that nobody opened is no review.
	expect(lines("review")).toEqual([]);

	await a.send(practice, { type: "text", text: "Practice this step." });
	await a.settled(practice);
	await a.send(practice, {
		type: "thinking",
		problemCallId: await problemOf(a, practice),
		text: "Because.",
	});
	await a.settled(practice);
	expect(lines("review")).toEqual([
		expect.objectContaining({
			...{ lessonChatId: id, stepId: "a", practiceChatId: practice, grade: "good" },
		}),
	]);
	const strength = await loadStepStrength(a.fetch, id);
	expect(strength.views.get("a")).toMatchObject({ sessions: 1 });
	expect((await readPracticeDue(a.fetch)).filter((s) => Date.parse(s.dueAt) < Date.now())).toEqual(
		[],
	);
});

it("a reply that the learner stops still writes the results before it", async () => {
	const id = lesson();
	const a = soloApp(store, [new Promise(() => {})]);
	await a.send(id, { type: "text", text: "Go on" });
	expect(lines("completed")).toEqual([]);
	expect((await a.post("/api/activity/abort", { kind: "turn", id })).status).toBe(200);
	await a.settled(id);
	expect(lines("completed")).toEqual([expect.objectContaining({ stepId: "a" })]);
});

/** A practice of the step "a" that ended with `outcome`. */
function practiced(lessonChatId: string, outcome = "solved"): string {
	const source = { lessonChatId, stepIds: ["a"] };
	const { id } = store.chats.createChat("Practice", "practice", source);
	const at = Date.now() - DAY;
	const calls = [call("problem", PROBLEM), conclude(outcome)] as { id: string; name: string }[];
	store.chats.saveMessages(id, [
		learner(`${id}-u`, at),
		...calls.flatMap((block, i) => [
			{ ...teacher(`${id}-${i}`, at + i)[0]!, stopReason: "toolUse", content: [block] } as never,
			{
				...{ id: `${id}-${i}r`, role: "toolResult", toolCallId: block.id, toolName: block.name },
				...{ content: [{ type: "text", text: "ok" }], isError: false, timestamp: at + i },
			} as never,
		]),
	]);
	return id;
}

it("the first read also adds the older practice results", async () => {
	const id = lesson();
	const practice = practiced(id);
	const strength = await loadStepStrength(soloApp(store).fetch, id);
	expect(strength.views.get("a")).toMatchObject({ sessions: 1 });
	expect(lines("review")).toEqual([
		expect.objectContaining({ lessonChatId: id, practiceChatId: practice, grade: "good" }),
	]);
});

it("the first read takes nothing from the copies of a computer", async () => {
	const record = store.chats.getChat(lesson())!;
	store.chats.importChat({ ...record, id: "chat_mirror" }, "mirror");
	await readPracticeDue(soloApp(store).fetch);
	expect(lines("completed").map((e) => e.type === "completed" && e.lessonChatId)).toEqual([
		record.id,
	]);
});

/** A lesson with the step "a" complete, and a copy of it. Gives the id of the copy. */
function copied(): string {
	const at = Date.now() - 3 * DAY;
	const versions = ["mine", "theirs"].map((id) =>
		version([...taught(at), learner(id, at + 20)], { tree: TREE }),
	);
	store.sync.families.receive(FAMILY, body(versions), { ...MAC, now: Date.now() });
	return store.chats.listChats().find((c) => c.id !== FAMILY)!.id;
}

it("a practice that names a copy counts for its lesson", async () => {
	practiced(copied());
	await readPracticeDue(soloApp(store).fetch);
	expect(lines("review")).toEqual([expect.objectContaining({ lessonChatId: FAMILY })]);
});

it("a practice from a copy counts after the first version is deleted", async () => {
	const copy = copied();
	const a = soloApp(store, [[call("problem", PROBLEM)], [conclude("solved")], [say("Done.")]]);
	const practice = await start(a, copy, ["a"]);
	expect((await a.remove(FAMILY)).status).toBe(200);
	expect(store.chats.getChat(copy)).toBeNull(); // the copy has the family id now
	await a.send(practice, { type: "text", text: "Practice this step." });
	await a.settled(practice);
	const problemCallId = await problemOf(a, practice);
	await a.send(practice, { type: "thinking", problemCallId, text: "Because." });
	await a.settled(practice);
	expect(lines("review")).toEqual([expect.objectContaining({ lessonChatId: FAMILY })]);
	const strength = await loadStepStrength(a.fetch, FAMILY);
	expect(strength.views.get("a")).toMatchObject({ sessions: 1 });
});

it("a fault of the ledger does not lose the reply, and the next turn writes the line", async () => {
	const id = lesson();
	const a = soloApp(store, [[say("One.")], [say("Two.")]]);
	store.db.exec("ALTER TABLE practice_events RENAME TO gone");
	await a.send(id, { type: "text", text: "Go on" });
	await a.settled(id);
	expect(JSON.stringify(store.chats.getChat(id)!.messages.at(-1))).toContain("One.");
	expect(a.turns.failure(id)).toBeUndefined();
	store.db.exec("ALTER TABLE gone RENAME TO practice_events");
	await a.send(id, { type: "text", text: "Go on" });
	await a.settled(id);
	expect(lines("completed")).toEqual([expect.objectContaining({ stepId: "a" })]);
});

describe("error states", () => {
	const refusal = (promise: Promise<unknown>) =>
		promise.then(
			() => "no refusal",
			(e: unknown) => describePracticeError(e),
		);

	it("the ledger cannot be read", async () => {
		const id = lesson();
		const a = soloApp(store);
		store.db.exec("ALTER TABLE practice_events RENAME TO gone");
		const said = "The phone could not read the practice data. Try again later.";
		expect(await refusal(readPracticeDue(a.fetch))).toBe(said);
		expect((await loadStepStrength(a.fetch, id)).error).toBe(said);
	});

	it("the study days stay, with no count of the steps", async () => {
		lesson();
		const a = soloApp(store);
		expect((await readStudySummary(a.fetch, "UTC")).counts.total.stepsComplete).toBe(1);
		store.db.exec("ALTER TABLE practice_events RENAME TO gone");
		const { counts } = await readStudySummary(a.fetch, "UTC");
		expect(counts.total.lessonsStarted).toBe(1);
		expect(counts.total.stepsComplete).toBeUndefined();
	});

	it("the lesson is deleted, or a step left the plan", async () => {
		const id = lesson();
		const a = soloApp(store);
		expect(await refusal(start(a, "chat_none", ["a"]))).toBe(
			"This session is not on this phone anymore. Refresh the list.",
		);
		store.chats.saveTree(id, { ...TREE, nodes: TREE.nodes.slice(1) });
		expect(await refusal(start(a, id, ["a"]))).toBe(
			"A step is no longer in the lesson plan. Close the plan, and then open it again.",
		);
		expect(store.chats.listChats()).toHaveLength(1);
		store.chats.deleteChat(id);
		expect(await loadStepStrength(a.fetch, id)).toMatchObject({ deleted: true });
	});

	it("no model: no session is made", async () => {
		const id = lesson();
		const a = soloApp(store, [], { openEngine: () => Promise.reject(new SoloRefusal("signIn")) });
		expect(await refusal(start(a, id, ["a"]))).toBe(
			"Open Settings, connect a provider, and then try again.",
		);
		expect(store.chats.listChats()).toHaveLength(1);
	});

	it("a start that stops in the middle leaves no session, also not in the Trash", async () => {
		const id = lesson();
		const before = dump(store);
		const save = store.chats.saveMessages;
		const a = soloApp({
			...store,
			chats: {
				...store.chats,
				saveMessages: (chat, messages) => {
					if (chat !== id) throw new Error("disk I/O error");
					save(chat, messages);
				},
			},
		});
		expect(await refusal(start(a, id, ["a"]))).toBe(
			"The phone could not start the practice. Try again.",
		);
		expect(dump(store)).toEqual(before);
	});
});

it("a copy and its lesson are one lesson in the ledger, and a deleted lesson leaves the due list", async () => {
	const at = Date.now() - 3 * DAY;
	const mine = [...taught(at), learner("mine", at + 20)];
	const theirs = [...taught(at), learner("theirs", at + 20)];
	store.sync.families.receive(
		FAMILY,
		body([version(mine, { tree: TREE }), version(theirs, { tree: TREE })]),
		{ ...MAC, now: Date.now() },
	);
	const a = soloApp(store);
	const ids = store.chats.listChats().map((c) => c.id);
	expect(ids).toHaveLength(2);
	expect(await readPracticeDue(a.fetch)).toEqual([
		expect.objectContaining({ lessonChatId: FAMILY, stepId: "a" }),
	]);
	expect(lines("completed")).toEqual([expect.objectContaining({ lessonChatId: FAMILY })]);
	for (const id of ids)
		expect([...(await loadStepStrength(a.fetch, id)).views.keys()]).toEqual(["a"]);
	expect((await readStudySummary(a.fetch, "UTC")).counts.total.stepsComplete).toBe(1);
	// The first copy is broken: the steps are still due through the other one.
	const seq = "chat_id = ? AND seq = 0";
	const [{ json }] = store.db.all<{ json: string }>(
		`SELECT json FROM messages WHERE ${seq}`,
		FAMILY,
	);
	store.db.run(`UPDATE messages SET json = 'x' WHERE ${seq}`, FAMILY);
	expect(await readPracticeDue(a.fetch)).toHaveLength(1);
	store.db.run(`UPDATE messages SET json = ? WHERE ${seq}`, json, FAMILY);
	for (const _ of ids) store.chats.deleteChat(store.chats.listChats()[0]!.id);
	expect(await readPracticeDue(a.fetch)).toEqual([]);
	expect((await readStudySummary(a.fetch, "UTC")).counts.total.stepsComplete).toBe(0);
});

it("a line from another device does not count while its lesson is deleted", async () => {
	const at = new Date(Date.now() - DAY).toISOString();
	store.sync.families.receive(FAMILY, body([version(users("p"), { kind: "practice" })]), MAC);
	const id = lesson();
	const review = { type: "review", lessonChatId: id, stepId: "a", grade: "good", at } as const;
	store.sync.practice.appendEvents([{ ...review, practiceChatId: FAMILY, device: "phone" }]);
	const a = soloApp(store);
	const sessions = async () => (await loadStepStrength(a.fetch, id)).views.get("a")!.sessions;
	expect(await sessions()).toBe(1);
	store.chats.deleteChat(FAMILY);
	expect(await sessions()).toBe(0);
});
