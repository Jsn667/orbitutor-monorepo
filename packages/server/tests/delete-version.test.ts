/** The delete request names the version that the dialog showed (ADR 0005, S4). The server deletes no other one. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { SourceDirectory } from "@orbitutor/core";
import { folderDeletionScope } from "@orbitutor/core/session-folders";
import { newFamily } from "@orbitutor/core/sync/index";
import { idsOf, iso, NOW, user, version } from "./helpers/sync-records.ts";
import { withDiskError, withoutDiskSync } from "./helpers/sync-disk.ts";

withoutDiskSync();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-delete-version-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
const { stores } = await import("../src/server/stores.ts");
const { GET: getList } = await import("#server/routes/chats.ts");
const { DELETE: deleteChat } = await import("#server/routes/chats/[id].ts");
const { DELETE: deleteFolder } = await import("#server/routes/graph/sources/folders/[id].ts");
const sourcesRoute = await import("#server/routes/graph/sources.ts");
const { chatStore, sourceOrganizationStore, syncStore } = stores;

beforeEach(() => { for (const name of fs.readdirSync(root)) fs.rmSync(path.join(root, name), { recursive: true, force: true }); });
after(() => fs.rmSync(root, { recursive: true, force: true }));

const L = "chat_mv27rrra_feff23b6";
const BUSY = "Another program changed this lesson at the same time. Try again.";
const messages = (ids: string) => ids.split(" ").map((id) => user(id));
const save = (...texts: string[]) => syncStore.updateFamily(L, () => newFamily(L, texts.map((text) => version(messages(text)))));
const state = () => {
	const read = syncStore.readFamily(L);
	return read.state === "ok" ? { live: read.family.versions.map(idsOf), trash: read.family.trash.map((entry) => idsOf(entry.version)) } : read.state;
};
interface Answer { status: number; json: { code?: string; error?: string; deletedChatIds?: string[]; sources?: { id: string }[] } }
const read = async (response: Response): Promise<Answer> => ({ status: response.status, json: await response.json() });
const keyOf = async (id = L): Promise<string> => ((await (await getList()).json()) as { chats: { id: string; versionKey: string }[] }).chats.find((chat) => chat.id === id)!.versionKey;
const remove = async (key?: string, mode = "preserve-graph") => read(await deleteChat(new Request(`http://x/api/chats/${L}?mode=${mode}${key === undefined ? "" : `&version=${key}`}`, { method: "DELETE" }), { params: Promise.resolve({ id: L }) }));
const directory = async () => (await (await sourcesRoute.GET()).json()) as SourceDirectory;

describe("the version of a delete", () => {
	it("the list gives the key, and it changes with a new message and not with a new name", async () => {
		save("a b");
		const first = await keyOf();
		assert.match(first, /^[0-9a-f]{64}$/);
		chatStore.renameChat(L, "Other");
		assert.equal(await keyOf(), first);
		chatStore.saveMessages(L, messages("a b c"));
		assert.notEqual(await keyOf(), first);
	});
	it("deletes the version that the dialog showed", async () => {
		save("a b");
		assert.equal((await remove(await keyOf())).status, 200);
		assert.deepEqual(state(), { live: [], trash: ["a b"] });
	});
	it("another version has the record now: \"busy\" with its text, and nothing changes", async () => {
		save("a b");
		const key = await keyOf();
		save("a c");
		const answer = await remove(key);
		assert.deepEqual([answer.status, answer.json.code, answer.json.error, state()], [409, "lesson_busy", BUSY, { live: ["a c"], trash: [] }]);
	});
	it("a second request after a lost answer succeeds, and deletes no other version", async () => {
		save("a b", "a c");
		const key = await keyOf();
		const gone = idsOf({ messages: chatStore.getChat(L)!.messages });
		assert.equal((await remove(key)).status, 200);
		const after = state();
		assert.equal((await remove(key)).status, 200);
		assert.deepEqual([state(), (after as { trash: string[] }).trash], [after, [gone]]);
	});
	it("the same when the lesson had only one version", async () => {
		save("a b");
		const key = await keyOf();
		await remove(key);
		assert.equal((await remove(key)).status, 200);
	});
	it("a delete that stopped, and then a delete of the version that is there now: this one goes", async () => {
		save("a b", "a c");
		const first = await keyOf();
		const { error } = console;
		console.error = () => undefined;
		const stopped = await withDiskErrorAsync(() => remove(first));
		syncStore.recoverFamilies();
		console.error = error;
		assert.notEqual(stopped.status, 200);
		const second = await keyOf();
		if (second !== first) {
			assert.equal((await remove(second)).status, 200);
			assert.deepEqual((state() as { live: string[] }).live, [], "not \"deleted, but the lesson stays\"");
		} else assert.fail("the error left the first version in its place");
	});
	it("a request with no key still works, for an app that does not know it", async () => {
		save("a b");
		assert.equal((await remove()).status, 200);
	});
	it("a bad key is an error and no delete", async () => {
		save("a b");
		assert.deepEqual([(await remove("")).status, (await remove("x")).status, state()], [400, 400, { live: ["a b"], trash: [] }]);
	});
	/** The lesson files cannot change after the family file did. */
	async function withDiskErrorAsync(work: () => Promise<Answer>): Promise<Answer> {
		let answer: Promise<Answer> | undefined;
		const { commit } = { commit: syncStore.updateFamily };
		let count = 0;
		syncStore.updateFamily = (id, update) => {
			if (count++ > 0) return commit(id, update);
			withDiskError("EIO", (name, file) => name === "unlinkSync" && file.includes(`${path.sep}chats${path.sep}`), () => commit(id, update));
			throw Object.assign(new Error("EIO"), { code: "EIO" });
		};
		try { answer = work(); return await answer; } finally { syncStore.updateFamily = commit; }
	}
});

describe("the version in a delete of a folder and of sources", () => {
	const place = () => sourceOrganizationStore.write({ version: 1, folders: [{ id: "f", name: "F", parentId: null, createdAt: iso(NOW) }], placements: { [L]: { folderId: "f" } } });
	const removeFolder = async (scope: object) => read(await deleteFolder(new Request("http://x/?mode=preserve-graph", { method: "DELETE", body: JSON.stringify(scope) }), { params: Promise.resolve({ id: "f" }) }));
	it("a folder with another version of a lesson asks the learner to look again", async () => {
		save("a b");
		place();
		const scope = folderDeletionScope(await directory(), "f")!;
		assert.match(scope.versionKeys![L]!, /^[0-9a-f]{64}$/);
		save("a c");
		place();
		const answer = await removeFolder(scope);
		assert.deepEqual([answer.status, answer.json.code, state()], [409, "folder_scope_changed", { live: ["a c"], trash: [] }]);
		const now = folderDeletionScope(await directory(), "f")!;
		assert.deepEqual([(await removeFolder(now)).json.deletedChatIds, state()], [[L], { live: [], trash: ["a c"] }]);
	});
	it("a folder with one of two versions: the answer does not name the lesson that is still here", async () => {
		save("a b", "a c");
		place();
		const answer = await removeFolder(folderDeletionScope(await directory(), "f")!);
		const { live } = state() as { live: string[] };
		assert.deepEqual([answer.status, live.length, answer.json.deletedChatIds], [200, 1, chatStore.getChat(L) ? [] : [L]]);
	});
	it("sources with another version of a lesson: \"busy\", and nothing changes", async () => {
		save("a b");
		const versionKeys = { [L]: await keyOf() };
		save("a c");
		const send = async (keys: unknown) => read(await sourcesRoute.DELETE(new Request("http://x", { method: "DELETE", body: JSON.stringify({ sourceIds: [L], folderIds: [], deleteSessions: true, versionKeys: keys }) })));
		const answer = await send(versionKeys);
		assert.deepEqual([answer.status, answer.json.code, answer.json.error, state()], [409, "lesson_busy", BUSY, { live: ["a c"], trash: [] }]);
		assert.equal((await send({ [L]: 5 })).status, 400);
		assert.equal((await send({ [L]: await keyOf() })).status, 200);
		assert.deepEqual(state(), { live: [], trash: ["a c"] });
	});
});
