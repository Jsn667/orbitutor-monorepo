/**
 * The learner deletes a lesson of this phone (ADR 0005, slice S8): the two
 * modes, a lesson that is busy, a stop at each point, and the error states.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DELETE_BODY } from "@/components/delete-session-sheet";
import { deleteSession } from "@/lib/sessions";
import { subscribe, type GraphNode } from "@/lib/shared";
import { describeError } from "@/lib/user-error";
import { deleteLesson } from "@/solo/delete-lesson";
import type { LocalChatStore } from "@/store/chat-store";
import { syncRules } from "@/store/sync-rules";

import { makeTestStore } from "../helpers/local-store";
import { call, say, scriptedEngine, type Scripted } from "../helpers/scripted-engine";
import { learner, soloApp } from "../helpers/solo-app";
import { body, dump, FAMILY, familyOf, MAC, users, version } from "../helpers/sync-records";

let store: ReturnType<typeof makeTestStore>;
beforeEach(() => {
	store = makeTestStore();
	for (const level of ["warn", "error", "info"] as const)
		jest.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
	jest.restoreAllMocks();
	store.close();
});

const text = (content = "Teach me the tides") => ({ type: "text", text: content });
function lesson(title = "Tides", ...ids: string[]): string {
	const { id } = store.chats.createChat(title);
	store.chats.saveMessages(id, users(...(ids.length > 0 ? ids : [`${title}-a`, `${title}-b`])));
	return id;
}
const refusalOf = (a: ReturnType<typeof soloApp>, id: string) =>
	deleteSession(a.fetch, id, "preserve-graph").then(
		() => "deleted",
		(e: unknown) => describeError(e),
	);
/** No reply can be saved. */
const noReplies: LocalChatStore["saveMessages"] = (id, messages) => {
	if (messages.at(-1)!.role === "assistant") throw new Error("disk I/O error");
	store.chats.saveMessages(id, messages);
};
const isListed = (id: string) => store.chats.listChats().some((c) => c.id === id);
const idea = (id: string, chatId: string, messageId: string): GraphNode =>
	({
		...{
			id,
			name: id,
			statement: `Idea ${id}`,
			aliases: [],
			createdAt: "2026-11-01T00:00:00.000Z",
		},
		provenance: [{ chatId, messageId, at: "2026-11-01T00:00:00.000Z" }],
	}) as unknown as GraphNode;

it.each([
	["preserve-graph", undefined, ["mine", "other"]],
	["preserve-graph", "preserve-graph", ["mine", "other"]],
	["delete-nodes", "delete-nodes", ["other"]],
])(
	"%s (?mode=%s): the lesson goes to the Trash with its message ids",
	async (saved, mode, ideas) => {
		const id = lesson("Tides", "a", "b");
		const other = lesson("Other", "c");
		store.graph.appendNode(idea("mine", id, "a"));
		store.graph.appendNode(idea("other", other, "c"));
		const events: string[] = [];
		const stop = subscribe(({ type }) => void events.push(type));
		const a = soloApp(store);
		expect(await a.remove(id, mode)).toEqual({ status: 200, body: { ok: true } });
		stop();
		expect(events).toEqual(["chats-changed", "sources-changed", "activity-changed"]);
		expect(store.chats.listChats().map((c) => c.id)).toEqual([other]);
		const family = familyOf(store, id);
		expect(family.deletes).toEqual([
			expect.objectContaining({
				family: id,
				messageIds: ["a", "b"],
				mode: saved,
				cancelled: false,
			}),
		]);
		// The text of the sheet says 30 days, and they start now.
		expect(store.sync.families.trash()).toEqual([
			expect.objectContaining({ family: id, title: "Tides", daysLeft: 30 }),
		]);
		expect(DELETE_BODY).toContain(`for ${syncRules().SYNC_LIMITS.trashDays} days of use`);
		const graph = await a.read<{ propositions: { id: string }[] }>("/api/graph");
		expect(graph.propositions.map((n) => n.id).sort()).toEqual(ideas);
		expect((await a.request("GET", `/api/chats/${id}`)).status).toBe(404);
		expect(store.sync.families.restore(store.sync.families.trash())).toEqual([]);
		expect(store.chats.getChat(id)!.messages.map((m) => m.id)).toEqual(["a", "b"]);
	},
);

describe("a busy lesson stays", () => {
	const REPLY =
		"The teacher is still busy in this session. Wait for the reply to end, or stop it, and then delete the session.";

	it("a reply runs. After its end, the delete works", async () => {
		let answer!: (blocks: ReturnType<typeof say>[]) => void;
		const slow: Scripted = new Promise((done) => (answer = done));
		const a = soloApp(store, [slow]);
		const id = lesson();
		await a.send(id, text());
		expect(await refusalOf(a, id)).toBe(REPLY);
		expect(isListed(id)).toBe(true);
		answer([say("The Moon.")]);
		await a.settled(id);
		expect(JSON.stringify(store.chats.getChat(id)!.messages)).toContain("The Moon.");
		expect(await refusalOf(a, id)).toBe("deleted");
	});

	it("a reply that waits for its model", async () => {
		let open!: () => void;
		const wait = new Promise<void>((done) => (open = done));
		const script = soloApp(store, [[say("The Moon.")]]);
		const a = soloApp(store, [], { openEngine: () => wait.then(() => script.engine) });
		const id = lesson();
		const sent = a.send(id, text());
		expect(await refusalOf(a, id)).toMatch(/^The phone still finishes its work/);
		open();
		expect((await sent).status).toBe(200);
		await a.settled(id);
		expect(JSON.stringify(store.chats.getChat(id)!.messages)).toContain("Teach me the tides");
	});

	it("an assistant works. Its saved result does not stop the delete", async () => {
		const id = lesson();
		const job = store.jobs.createJob({
			chatId: id,
			kind: "research",
			toolCallId: "call_1",
			input: {},
		} as never);
		store.jobs.updateJob(job.id, { status: "running" } as never);
		const a = soloApp(store);
		expect(await refusalOf(a, id)).toBe(
			"An assistant still works for this session. Wait for it to end, or stop it, and then delete the session.",
		);
		expect(isListed(id)).toBe(true);
		store.jobs.updateJob(job.id, { status: "done" } as never);
		expect(await refusalOf(a, id)).toBe("deleted");
	});

	it("a copy is busy, because the copy can get another id", async () => {
		const two = [version(users("a", "b")), version(users("a", "c"))];
		store.sync.families.receive(FAMILY, body(two), MAC);
		const copy = store.chats.listChats().find((c) => c.id !== FAMILY)!.id;
		let answer!: (blocks: ReturnType<typeof say>[]) => void;
		const a = soloApp(store, [new Promise((done) => (answer = done))]);
		await a.send(copy, text());
		expect(await refusalOf(a, FAMILY)).toBe(
			"Another copy of this session is still busy. Wait for its work to end, and then delete this session.",
		);
		answer([say("The Moon.")]);
		await a.settled(copy);
		expect(await refusalOf(a, FAMILY)).toBe("deleted");
		const [left] = store.chats.listChats();
		expect(JSON.stringify(store.chats.getChat(left!.id)!.messages)).toContain("The Moon.");
	});
});

describe("a graph update of the lesson", () => {
	const limits = { graph: 1, context: 150_000 };

	it("stops, and then the lesson goes", async () => {
		// The update never answers: only the delete ends it.
		const a = soloApp(store, [[say("The Moon.")], new Promise(() => {})], { limits });
		const id = lesson();
		await a.send(id, text());
		await a.settled(id);
		expect((await a.read<{ runs: unknown[] }>("/api/graph/status")).runs).toHaveLength(1);
		expect(await refusalOf(a, id)).toBe("deleted");
		expect((await a.read<{ runs: unknown[] }>("/api/graph/status")).runs).toHaveLength(0);
		expect(isListed(id)).toBe(false);
	});

	it("that does not stop in time: the lesson stays", async () => {
		const a = soloApp(store, [[say("The Moon.")], new Promise(() => {})], { limits });
		const id = lesson();
		await a.send(id, text());
		await a.settled(id);
		const refused = await deleteLesson(store, a.turns, id, "preserve-graph", -1).catch(
			(e: unknown) => e,
		);
		expect(describeError(refused)).toBe(
			"The phone still finishes its work on this session. Wait a moment, and then try again.",
		);
		expect(isListed(id)).toBe(true);
		expect(await refusalOf(a, id)).toBe("deleted");
	});

	it("a message that the learner sends during the wait keeps the lesson", async () => {
		const never: Scripted = new Promise(() => {});
		const a = soloApp(store, [[say("The Moon.")], never, never], { limits });
		const id = lesson();
		await a.send(id, text());
		await a.settled(id);
		const deleting = refusalOf(a, id);
		await a.send(id, text("Go on"));
		expect(await deleting).toMatch(/^The teacher is still busy/);
		expect(isListed(id)).toBe(true);
		a.turns.abort(id);
		await a.settled(id);
	});
});

it("a summary that runs keeps the lesson until its end", async () => {
	let answer!: (blocks: ReturnType<typeof say>[]) => void;
	const slow: Scripted = new Promise((done) => (answer = done));
	const limits = { graph: 1_000_000, context: 20_000 };
	const script = scriptedEngine([[say("One.")], [say("Two.")], slow]);
	// The model says that the lesson is long, so the summary starts after the reply.
	const engine = {
		...script.engine,
		streamFn: (...request: Parameters<typeof script.engine.streamFn>) => {
			const stream = script.engine.streamFn(...request) as {
				result(): Promise<{ usage: { input: number; totalTokens: number } }>;
			};
			void stream.result().then(({ usage }) => (usage.input = usage.totalTokens = 60_000));
			return stream;
		},
	};
	const a = soloApp(store, [], { limits, openEngine: async () => engine });
	const { id } = store.chats.createChat("Long");
	for (const _ of [1, 2]) {
		await a.send(id, text("The sea moves. ".repeat(6_700)));
		await a.settled(id);
	}
	expect(await a.read(`/api/chats/${id}`)).toMatchObject({ compacting: true });
	const refused = await deleteLesson(store, a.turns, id, "preserve-graph", 0).catch(
		(e: unknown) => e,
	);
	expect(describeError(refused)).toMatch(/^The phone still finishes its work/);
	expect(isListed(id)).toBe(true);
	const deleting = refusalOf(a, id);
	answer([say("SUMMARY: the sea moves.")]);
	expect(await deleting).toBe("deleted");
});

it("a graph update of a copy also ends before the delete", async () => {
	const two = [version(users("a", "b")), version(users("a", "c"))];
	store.sync.families.receive(FAMILY, body(two), MAC);
	const copy = store.chats.listChats().find((c) => c.id !== FAMILY)!.id;
	const limits = { graph: 1, context: 150_000 };
	const a = soloApp(store, [[say("The Moon.")], new Promise(() => {})], { limits });
	await a.send(copy, text());
	await a.settled(copy);
	const runs = async () => (await a.read<{ runs: unknown[] }>("/api/graph/status")).runs;
	expect(await runs()).toHaveLength(1);
	expect(await refusalOf(a, FAMILY)).toBe("deleted");
	expect(await runs()).toHaveLength(0);
});

it("the old id of a copy keeps no failure after the delete", async () => {
	const two = [version(users("a", "b")), version(users("a", "c"))];
	store.sync.families.receive(FAMILY, body(two), MAC);
	const copy = store.chats.listChats().find((c) => c.id !== FAMILY)!.id;
	const a = soloApp(store, [[say("Lost.")]], {
		store: { ...store, chats: { ...store.chats, saveMessages: noReplies } },
	});
	await a.send(copy, text());
	await a.settled(copy);
	expect(a.turns.failure(copy)).toBeDefined();
	expect(await refusalOf(a, FAMILY)).toBe("deleted");
	expect(a.turns.failure(copy)).toBeUndefined();
});

it("a copy that gets the id of the deleted lesson does not get its failure", async () => {
	const two = [version(users("a", "b")), version(users("a", "c"))];
	store.sync.families.receive(FAMILY, body(two), MAC);
	const copy = JSON.stringify(
		store.chats.getChat(store.chats.listChats().find((c) => c.id !== FAMILY)!.id)!.messages,
	);
	const a = soloApp(store, [[say("Lost.")]], {
		store: { ...store, chats: { ...store.chats, saveMessages: noReplies } },
	});
	await a.send(FAMILY, text());
	await a.settled(FAMILY);
	expect(a.turns.failure(FAMILY)).toBeDefined();
	expect(await refusalOf(a, FAMILY)).toBe("deleted");
	expect(JSON.stringify(store.chats.getChat(FAMILY)!.messages)).toBe(copy);
	expect(a.turns.failure(FAMILY)).toBeUndefined();
});

it("no teacher sees the ideas that went with a deleted lesson", async () => {
	const gone = lesson("Gone", "a");
	store.graph.appendNode(idea("hidden", gone, "a"));
	expect((await soloApp(store).remove(gone, "delete-nodes")).status).toBe(200);
	const list = () => [call("list_propositions", { session: gone })];
	const { id: practice } = store.chats.createChat("Practice", "practice");
	const { id: fresh } = store.chats.createChat("Fresh");
	const target = { statement: "Why?", mode: "recall", modelSolution: "x", target: ["hidden"] };
	for (const [id, replies] of [
		[fresh, [list(), [say("Done.")]]],
		[practice, [list(), [call("problem", target)], [say("Done.")]]],
	] as [string, Scripted[]][]) {
		const a = soloApp(store, replies);
		await a.send(id, text());
		await a.settled(id);
		const results = store.chats.getChat(id)!.messages.filter((m) => m.role === "toolResult");
		expect(results.length).toBeGreaterThan(0);
		expect(JSON.stringify(results[0])).toContain("No propositions born in session");
		// The practice cannot have a problem for an idea that is gone.
		if (id === practice) expect(results[1]).toMatchObject({ isError: true });
	}
});

describe("error states", () => {
	it("a lesson that is gone, and a second delete", async () => {
		const id = lesson();
		const a = soloApp(store);
		const said = "This session is not on this phone anymore. Refresh the list.";
		expect(await refusalOf(a, "chat_none")).toBe(said);
		expect(await refusalOf(a, id)).toBe("deleted");
		expect(await refusalOf(a, id)).toBe(said);
		expect(store.sync.families.trash()).toHaveLength(1);
	});

	it("a broken lesson and a lesson of a newer app stay as they are", async () => {
		const broken = lesson("Broken");
		store.db.run("UPDATE messages SET json = 'x' WHERE chat_id = ? AND seq = 0", broken);
		const newer = lesson("Newer");
		store.db.run("UPDATE chats SET version = 99 WHERE id = ?", newer);
		const before = dump(store);
		const a = soloApp(store);
		expect(await refusalOf(a, broken)).toBe(
			"This phone cannot read this session, so it did not change it. The session stays in your list.",
		);
		expect(await refusalOf(a, newer)).toBe(
			"A newer version of OrbiTutor saved this session. Update OrbiTutor on this phone.",
		);
		expect(dump(store)).toEqual(before);
	});

	it.each([
		[
			"database or disk is full",
			"This phone has no space for the lessons. Free some space, and then try again.",
		],
		[
			"disk I/O error",
			"The phone could not delete this session. It stays in your list. Try again.",
		],
	])("%s: nothing changes", async (fault, said) => {
		const id = lesson();
		const before = dump(store);
		const a = soloApp({
			...store,
			chats: {
				...store.chats,
				deleteChat: (chat, mode) =>
					store.db.transaction(() => {
						store.chats.deleteChat(chat, mode);
						throw new Error(fault);
					}),
			},
		});
		expect(await refusalOf(a, id)).toBe(said);
		expect(dump(store)).toEqual(before);
	});

	it("a mode that is not valid deletes nothing", async () => {
		const id = lesson();
		expect((await soloApp(store).remove(id, "everything")).status).toBe(400);
		expect(isListed(id)).toBe(true);
	});

	it("a copy of a lesson of a computer is not deleted here", async () => {
		const at = "2026-11-01T00:00:00.000Z";
		const record = { id: "chat_mac", title: "Mac", createdAt: at, updatedAt: at, messages: [] };
		store.chats.importChat(record as never, "mirror");
		expect(await refusalOf(soloApp(store), "chat_mac")).toMatch(/not on this phone/);
		expect(store.chats.getChat("chat_mac")).not.toBeNull();
	});
});

it("a stop at any write leaves the lesson in the list or in the Trash", async () => {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "s8-delete-"));
	try {
		const file = path.join(folder, "store.db");
		const first = makeTestStore(file);
		const { id } = first.chats.createChat("Tides");
		first.chats.saveMessages(id, [learner("a", 1), learner("b", 2)]);
		const all = dump(first);
		first.close();
		let stops = 0;
		for (let stopAt = 1; ; stopAt++) {
			const copy = path.join(folder, `copy-${stopAt}.db`);
			for (const end of ["", "-wal"])
				if (fs.existsSync(file + end)) fs.copyFileSync(file + end, copy + end);
			const app = makeTestStore(copy);
			let writes = 0;
			// The app stops: no later statement runs, also no rollback.
			const { run } = app.db;
			const stopped = jest.spyOn(app.db, "run").mockImplementation((source, ...params) => {
				if (++writes >= stopAt) throw new Error("stopped");
				return run(source, ...params);
			});
			const outcome = await refusalOf(soloApp(app), id);
			stopped.mockRestore();
			app.close();
			const next = makeTestStore(copy);
			const inList = next.chats.getChat(id)?.messages.length === 2;
			const inTrash = next.sync.families.trash().length === 1;
			expect([inList, inTrash]).toEqual(outcome === "deleted" ? [false, true] : [true, false]);
			if (outcome !== "deleted") expect(dump(next)).toEqual(all);
			next.close();
			if (outcome === "deleted") break;
			stops++;
		}
		expect(stops).toBeGreaterThan(5);
	} finally {
		fs.rmSync(folder, { recursive: true, force: true });
	}
});
