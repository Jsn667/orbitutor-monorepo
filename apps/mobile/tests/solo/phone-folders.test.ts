/** The folders of this phone with no computer (ADR 0005, slice S8). */
import { describeFolderError, MAX_FOLDERS } from "@/lib/folder-actions";
import { changeFolders, readSourceDirectory } from "@/lib/graph-api";
import { LESSON_NAME_CHARS } from "@orbitutor/core/lesson-name";

import { subscribe, type OrganizationAction } from "@/lib/shared";

import { makeTestStore } from "../helpers/local-store";
import { soloApp } from "../helpers/solo-app";
import { body, dump, FAMILY, familyOf, MAC, users, version } from "../helpers/sync-records";

let store: ReturnType<typeof makeTestStore>;
beforeEach(() => {
	store = makeTestStore();
	jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
	jest.restoreAllMocks();
	store.close();
});

const MAC_FOLDER = "folder_00000000-0000-4000-8000-000000000001";
const change = (action: OrganizationAction) => changeFolders(soloApp(store).fetch, action);
const refusalOf = (action: OrganizationAction) =>
	change(action).then(
		() => "no refusal",
		(e: unknown) => describeFolderError(e),
	);
const create = async (name: string, parentId: string | null = null) =>
	(await change({ action: "create-folder", name, parentId })).createdFolderId!;
const move = (kind: "source" | "folder", id: string, parentId: string | null) =>
	({ action: "move", kind, id, parentId }) as const;
const shown = async () => {
	const { organization } = await readSourceDirectory(soloApp(store).fetch);
	return {
		folders: organization.folders.map(({ name, parentId }) => [name, parentId]),
		placeOf: (id: string) => organization.placements[id]?.folderId ?? null,
	};
};
const savedFolder = (id: string) =>
	store.sync.organization.read().folders.find((f) => f.id === id)!;

it("makes, renames, moves and deletes folders, and moves and renames a lesson", async () => {
	const { id } = store.chats.createChat("Tides");
	const events: string[] = [];
	const stop = subscribe(({ type }) => void events.push(type));
	const sea = await create("Sea");
	const moon = await create("Moon", sea);
	expect((await shown()).folders).toEqual([
		["Sea", null],
		["Moon", sea],
	]);
	await change({ action: "rename-folder", id: moon, name: "The Moon" });
	await change(move("folder", moon, null));
	expect((await shown()).folders).toEqual([
		["Sea", null],
		["The Moon", null],
	]);
	await change(move("source", id, sea));
	expect((await shown()).placeOf(id)).toBe(sea);
	await change({ action: "rename-source", id, name: "The tides" });
	expect(store.chats.getChat(id)!.title).toBe("The tides");
	expect((await shown()).placeOf(id)).toBe(sea);
	await change(move("source", id, null));
	expect((await shown()).placeOf(id)).toBeNull();
	await change({ action: "delete-folder", id: sea });
	expect((await shown()).folders).toEqual([["The Moon", null]]);
	expect(new Set(events)).toEqual(new Set(["sources-changed", "chats-changed"]));
	stop();
});

it("each change has a higher number, and a deleted folder keeps its id for the sync", async () => {
	const id = await create("Sea");
	const first = savedFolder(id);
	expect(first).toMatchObject({ by: "phone", value: { name: "Sea", deleted: false } });
	expect(first.change).toBeGreaterThan(Date.now() - 60_000);
	// Two changes in the same millisecond, and a clock that goes back.
	jest.spyOn(Date, "now").mockReturnValue(first.change - 5000);
	await change({ action: "rename-folder", id, name: "Ocean" });
	expect(savedFolder(id).change).toBe(first.change + 1);
	await change({ action: "delete-folder", id });
	expect(savedFolder(id)).toMatchObject({
		change: first.change + 2,
		value: { name: "Ocean", deleted: true },
	});
});

it("a changed folder or lesson of a computer becomes one of the learner", async () => {
	const folder = {
		...{ id: MAC_FOLDER, createdAt: "2026-10-01T00:00:00.000Z", change: 7, by: "computer" },
		value: { name: "Mac", parentId: null, deleted: false },
	};
	store.sync.organization.receive({ folders: [folder], placements: [] }, MAC);
	store.sync.families.receive(FAMILY, body([version(users("a"))]), MAC);
	expect(savedFolder(MAC_FOLDER).carrier).toBe("mac-1");
	await change({ action: "rename-folder", id: MAC_FOLDER, name: "Mine" });
	expect(savedFolder(MAC_FOLDER)).not.toHaveProperty("carrier");
	await change(move("source", FAMILY, MAC_FOLDER));
	const [moved] = familyOf(store).versions;
	expect(moved).toMatchObject({ folder: { value: MAC_FOLDER, by: "phone" } });
	expect(moved!.folder.change).toBeGreaterThan(0);
	expect(moved).not.toHaveProperty("carrier");
	expect(moved!.messages.map((m) => m.id)).toEqual(["a"]);
});

it("moves only the selected copy of a lesson", async () => {
	const sea = await create("Sea");
	const two = [version(users("a", "b")), version(users("a", "c"))];
	store.sync.families.receive(FAMILY, body(two), MAC);
	const copy = store.chats.listChats().find((c) => c.id !== FAMILY)!.id;
	await change(move("source", copy, sea));
	const { placeOf } = await shown();
	expect([placeOf(FAMILY), placeOf(copy)]).toEqual([null, sea]);
});

it("cuts a name that is too long for the sync", async () => {
	const long = "x".repeat(LESSON_NAME_CHARS + 50);
	const id = await create(long);
	expect(savedFolder(id).value.name).toHaveLength(LESSON_NAME_CHARS);
	await change({ action: "rename-folder", id, name: `y${long}` });
	expect(savedFolder(id).value.name).toHaveLength(LESSON_NAME_CHARS);
});

it("the same folder again changes nothing", async () => {
	const { id } = store.chats.createChat("Tides");
	const sea = await create("Sea");
	await change(move("source", id, sea));
	const before = dump(store);
	await change(move("source", id, sea));
	expect(dump(store)).toEqual(before);
});

describe("error states", () => {
	it("a folder that is gone", async () => {
		const { id } = store.chats.createChat("Tides");
		const said = "This folder is not on this phone anymore. Refresh the list.";
		for (const action of [
			{ action: "create-folder", name: "x", parentId: "gone" },
			{ action: "rename-folder", id: "gone", name: "x" },
			{ action: "delete-folder", id: "gone" },
			move("source", id, "gone"),
			move("folder", "gone", null),
		] as const)
			expect(await refusalOf(action)).toBe(said);
	});

	it("a folder that is not empty: a lesson, a subfolder or an imported note", async () => {
		const { id } = store.chats.createChat("Tides");
		const said = "Move the sessions out first.";
		const sea = await create("Sea");
		await change(move("source", id, sea));
		expect(await refusalOf({ action: "delete-folder", id: sea })).toBe(said);
		await change(move("source", id, null));
		const moon = await create("Moon", sea);
		expect(await refusalOf({ action: "delete-folder", id: sea })).toBe(said);
		const place = { id: "src_0123456789ab", value: { folderId: moon }, change: 1, by: "computer" };
		store.sync.organization.receive({ folders: [], placements: [place] }, MAC);
		expect(await refusalOf({ action: "delete-folder", id: moon })).toBe(said);
	});

	it("a folder inside itself", async () => {
		const sea = await create("Sea");
		const moon = await create("Moon", sea);
		expect(await refusalOf(move("folder", sea, moon))).toBe(
			"A folder cannot go inside itself or its subfolders.",
		);
	});

	it("too many folders. A deleted folder does not count", async () => {
		const at = { createdAt: "2026-10-01T00:00:00.000Z", change: 1, by: "phone" as const };
		const folders = Array.from({ length: MAX_FOLDERS }, (_, i) => ({
			...{ id: `f${i}`, ...at },
			value: { name: `F${i}`, parentId: null, deleted: false },
		}));
		store.sync.organization.save({ folders, placements: [] });
		expect(await refusalOf({ action: "create-folder", name: "x", parentId: null })).toBe(
			"This phone has the most folders it can keep (500). Delete a folder first.",
		);
		await change({ action: "delete-folder", id: "f0" });
		expect(await create("x")).toMatch(/^folder_/);
	});

	it("a lesson that is gone, broken or of a newer app stays as it is", async () => {
		const sea = await create("Sea");
		expect(await refusalOf(move("source", "chat_none", sea))).toBe(
			"This session is not on this phone anymore. Refresh the list.",
		);
		const { id: broken } = store.chats.createChat("Broken");
		store.chats.saveMessages(broken, users("a"));
		store.db.run("UPDATE messages SET json = 'x' WHERE chat_id = ?", broken);
		const { id: newer } = store.chats.createChat("Newer");
		store.db.run("UPDATE chats SET version = 99 WHERE id = ?", newer);
		const before = dump(store);
		for (const [id, said] of [
			[
				broken,
				"This phone cannot read this session, so it did not change it. The session stays in your list.",
			],
			[newer, "A newer version of OrbiTutor saved this session. Update OrbiTutor on this phone."],
		] as const) {
			expect(await refusalOf(move("source", id, sea))).toBe(said);
			expect(await refusalOf({ action: "rename-source", id, name: "x" })).toBe(said);
		}
		expect(dump(store)).toEqual(before);
	});

	it("a full disk: nothing changes", async () => {
		const { id } = store.chats.createChat("Tides");
		const sea = await create("Sea");
		const before = dump(store);
		const a = soloApp({
			...store,
			db: {
				...store.db,
				transaction: (task) =>
					store.db.transaction(() => {
						task();
						throw new Error("database or disk is full");
					}),
			},
		});
		for (const action of [move("source", id, sea), move("folder", sea, null)]) {
			const e = await changeFolders(a.fetch, action).catch((error: unknown) => error);
			expect(describeFolderError(e)).toBe(
				"The phone could not save this. Check the free space on the phone, and then try again.",
			);
		}
		expect(dump(store)).toEqual(before);
	});

	it("a request that is not valid shows no raw text", async () => {
		expect(await refusalOf({ action: "explode" } as never)).toBe(
			"Something went wrong. Try again.",
		);
	});
});

it("a restored lesson whose folder is gone shows at the top level", async () => {
	const { id } = store.chats.createChat("Tides");
	store.chats.saveMessages(id, users("a"));
	const sea = await create("Sea");
	await change(move("source", id, sea));
	store.chats.deleteChat(id);
	await change({ action: "delete-folder", id: sea });
	store.sync.families.restore(store.sync.families.trash());
	expect((await shown()).placeOf(id)).toBeNull();
});
