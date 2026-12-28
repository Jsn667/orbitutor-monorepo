/**
 * The work of a sync must not grow with what the other device can choose, or
 * with a Trash that has nothing to do (ADR 0005, slice S3). These tests count
 * the SQL statements, because a time depends on the machine.
 */
import { sha256OfBase64 } from "@/store/image-files";

import { makeTestStore } from "../helpers/local-store";
import {
	body,
	deleteOf,
	FAMILY,
	familyOf,
	MAC,
	NOW,
	OTHER,
	user,
	users,
	version,
	type TestStore,
} from "../helpers/sync-records";
import { PNG } from "../helpers/store-v1";

const PICTURE = sha256OfBase64(PNG);

let store: TestStore;
beforeEach(() => {
	store = makeTestStore();
});
afterEach(() => {
	jest.restoreAllMocks();
	store.close();
});
const receive = (raw: unknown, id = FAMILY) => store.sync.families.receive(id, raw, MAC);
const lesson = (...ids: string[]) => {
	const { id } = store.chats.createChat("Mine");
	store.chats.saveMessages(id, users(...ids));
	return id;
};
/** The SQL statements of a task. */
function statements(task: () => unknown): string[] {
	const found: string[] = [];
	const spies = (["run", "all", "first"] as const).map((name) => {
		const real = store.db[name].bind(store.db) as (source: string, ...rest: never[]) => unknown;
		return jest.spyOn(store.db, name).mockImplementation(((source: string, ...rest: never[]) => {
			found.push(source);
			return real(source, ...rest);
		}) as never);
	});
	task();
	for (const spy of spies) spy.mockRestore();
	return found;
}
const block = (sha256: string) => ({ type: "image", mimeType: "image/png", sha256 });

describe("a family with 2,000 ids of pictures", () => {
	const ids = Array.from({ length: 2000 }, (_, i) => i.toString(16).padStart(64, "a"));
	const reply = {
		id: "h1",
		role: "assistant",
		content: [
			{
				type: "toolCall",
				id: "c",
				name: "t",
				arguments: { list: ids.map((sha256) => ({ sha256 })) },
			},
		],
		api: "a",
		provider: "p",
		model: "m",
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: NOW - 1000,
	} as never;
	const raw = body([version([user("a"), reply])]);

	it("needs the same few statements as a small family for each step", () => {
		expect(receive(raw)).toMatchObject({ ok: true });
		expect(JSON.stringify(familyOf(store))).toContain(ids[1999]);
		const steps: [string, () => unknown][] = [
			["the same body again", () => receive(raw)],
			["a delete", () => receive(body([], [deleteOf(FAMILY, ["a", "h1"])]))],
			["a day", () => store.sync.passTrashDay("2026-11-24")],
			["the empty Trash", () => store.sync.emptyTrash()],
		];
		for (const [name, task] of steps)
			expect([name, statements(task).length < 60]).toEqual([name, true]);
		expect(store.sync.families.trash()).toEqual([]);
	});
});

describe("the check of the pictures", () => {
	/** A full read of the messages or of the Trash. */
	const scans = (list: string[]) =>
		list.filter((source) => /FROM (messages|lesson_trash|other_texts)[^=]*instr/.test(source));

	it("reads no text when the family keeps all its pictures", () => {
		receive(body([version([user("a", { content: [block(PICTURE)] })])]));
		store.sync.pictures.save(PICTURE, "image/png", PNG);
		const list = statements(() =>
			receive(body([version([user("a", { content: [block(PICTURE)] }), user("b")])])),
		);
		expect(familyOf(store).versions[0]!.messages).toHaveLength(2);
		expect(scans(list)).toEqual([]);
		expect(store.files.names()).toEqual([`${PICTURE}.png`]);
	});

	it("reads the texts one time when many families leave the Trash", () => {
		for (let i = 0; i < 12; i++) {
			const id = `chat_abcdef12_${String(i).padStart(8, "0")}`;
			const picture = i.toString(16).padStart(64, "b");
			receive(body([version([user("a", { content: [block(picture)] })])]), id);
			store.files.write(`${picture}.png`, PNG);
			store.chats.deleteChat(id);
		}
		const list = statements(() => store.sync.emptyTrash());
		expect(store.files.names()).toEqual([]);
		expect(scans(list)).toHaveLength(3);
	});

	it.each([
		[
			"another lesson",
			() => receive(body([version([user("m", { content: [block(PICTURE)] })])]), OTHER),
		],
		[
			"a version in the Trash",
			() => {
				receive(body([version([user("m", { content: [block(PICTURE)] })])]), OTHER);
				store.chats.deleteChat(OTHER);
			},
		],
		[
			"another text of a message",
			() => {
				const id = lesson("m");
				receive(body([version([user("m", { content: [block(PICTURE)] })])]), id);
				expect(familyOf(store, id).otherTexts).toHaveLength(1);
			},
		],
		[
			"a picture of a version in the Trash",
			() => {
				const id = lesson("m");
				store.chats.saveImageSnapshot(id, PICTURE, {
					mimeType: "image/png",
					data: PNG,
					width: 2,
					height: 3,
				});
				store.chats.deleteChat(id);
			},
		],
	])("keeps a picture that %s uses", (_name, use) => {
		store.db.transaction(use);
		receive(body([version([user("a", { content: [block(PICTURE)] })])]));
		store.sync.pictures.save(PICTURE, "image/png", PNG);
		store.chats.deleteChat(FAMILY);
		// Only this lesson leaves the Trash.
		store.db.run("UPDATE lesson_trash SET days_left = 1 WHERE family_id = ?", FAMILY);
		store.db.run("UPDATE lesson_trash SET days_left = 9 WHERE family_id <> ?", FAMILY);
		store.sync.passTrashDay("2026-11-24");
		expect(store.sync.families.trash().some((t) => t.family === FAMILY)).toBe(false);
		expect(store.files.names()).toEqual([`${PICTURE}.png`]);
	});

	it("finds a used picture after many other texts with pictures", () => {
		const others = Array.from({ length: 50 }, (_, i) =>
			user(`m${i}`, { content: [block(i.toString(16).padStart(64, "c"))] }),
		);
		receive(body([version([...others, user("last", { content: [block(PICTURE)] })])]), OTHER);
		receive(body([version([user("a", { content: [block(PICTURE)] })])]));
		store.sync.pictures.save(PICTURE, "image/png", PNG);
		store.chats.deleteChat(FAMILY);
		store.sync.emptyTrash();
		expect(store.files.names()).toEqual([`${PICTURE}.png`]);
	});

	it("reads the versions in the Trash one at a time, because each can be large", () => {
		for (let i = 0; i < 5; i++) {
			const id = `chat_abcdef12_${String(i).padStart(8, "0")}`;
			receive(body([version([user("a", { content: [block(PICTURE)] })])]), id);
			store.chats.deleteChat(id);
		}
		receive(body([version([user("a", { content: [block("d".repeat(64))] })])]));
		store.chats.deleteChat(FAMILY);
		store.db.run("UPDATE lesson_trash SET days_left = 1 WHERE family_id = ?", FAMILY);
		let largest = 0;
		const all = store.db.all.bind(store.db);
		jest.spyOn(store.db, "all").mockImplementation(((source: string, ...params: never[]) => {
			const rows = all(source, ...params);
			if (/FROM lesson_trash[^=]*instr/.test(source)) largest = Math.max(largest, rows.length);
			return rows;
		}) as never);
		store.sync.passTrashDay("2026-11-24");
		expect(largest).toBe(1);
	});

	it("keeps a picture that comes back into a lesson in the same transaction", () => {
		receive(body([version([user("a", { content: [block(PICTURE)] })])]));
		store.sync.pictures.save(PICTURE, "image/png", PNG);
		store.db.transaction(() => {
			store.chats.deleteChat(FAMILY);
			store.sync.emptyTrash();
			receive(body([version([user("m", { content: [block(PICTURE)] })])]), OTHER);
		});
		expect(store.files.names()).toEqual([`${PICTURE}.png`]);
	});
});

describe("a day of the Trash", () => {
	it("reads and writes only the families with a version that leaves", () => {
		const [waits, runs, ends] = [lesson("a"), lesson("b"), lesson("c")];
		for (const id of [runs, ends]) store.chats.deleteChat(id);
		receive(body([], [deleteOf(waits, ["a"])]), waits);
		store.db.run("UPDATE lesson_trash SET days_left = 2 WHERE family_id = ?", runs);
		store.db.run("UPDATE lesson_trash SET days_left = 1 WHERE family_id = ?", ends);
		const texts = () => store.db.all("SELECT rowid, json FROM lesson_trash ORDER BY rowid");
		const before = texts();
		const load = statements(() => store.sync.passTrashDay("2026-11-24")).filter((source) =>
			/SELECT \* FROM lesson_trash/.test(source),
		);
		expect(load).toHaveLength(1);
		expect(
			Object.fromEntries(store.sync.families.trash().map((t) => [t.family, t.daysLeft])),
		).toEqual({ [waits]: null, [runs]: 1 });
		// The other rows are the same rows, not new ones.
		expect(texts()).toEqual(before.filter((_, i) => i !== 1));
	});

	it("loads nothing when no version leaves", () => {
		store.chats.deleteChat(lesson("a"));
		const list = statements(() => store.sync.passTrashDay("2026-11-24"));
		expect(list.filter((source) => /SELECT \* FROM/.test(source))).toEqual([]);
		expect(list.filter((source) => /lesson_trash SET days_left/.test(source))).toHaveLength(1);
		expect(store.sync.families.trash()[0]!.daysLeft).toBe(29);
	});

	it("counts a day for the other versions of a family when one leaves", () => {
		const id = lesson("a", "b");
		receive(body([version(users("a", "c"))]), id);
		for (const chat of store.chats.listChats()) store.chats.deleteChat(chat.id);
		expect(store.sync.families.trash()).toHaveLength(2);
		store.db.run("UPDATE lesson_trash SET days_left = 1 WHERE seq = 0");
		store.sync.passTrashDay("2026-11-24");
		expect(store.sync.families.trash().map((t) => t.daysLeft)).toEqual([29]);
	});
});

describe("the view of the graph", () => {
	it("reads only the families that can hide an idea", () => {
		const ids = Array.from({ length: 5 }, (_, i) => lesson(`m${i}`));
		ids.forEach((chatId, i) =>
			store.graph.appendNode({
				id: `n_${String(i).padStart(12, "0")}`,
				name: `Idea ${i}`,
				statement: "S",
				aliases: [],
				createdAt: new Date(NOW).toISOString(),
				provenance: [{ chatId, messageId: `m${i}` }],
			}),
		);
		store.chats.deleteChat(ids[0]!, "delete-nodes");
		store.chats.deleteChat(ids[1]!, "preserve-graph");
		const list = statements(() =>
			expect(store.sync.graph.view()!.nodes.map((n) => n.name)).toEqual([
				"Idea 1",
				"Idea 2",
				"Idea 3",
				"Idea 4",
			]),
		);
		expect(list.filter((source) => /SELECT \* FROM chats/.test(source))).toHaveLength(1);
	});
});
