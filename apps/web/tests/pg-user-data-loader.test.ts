/**
 * The hosted user-data loader (src/store/pg/user-data-loader.ts) with the
 * WS2a adapters on a throwaway Postgres: the golden fixtures round-trip
 * exactly, inline images live in the blob store (never in rows), users stay
 * apart, the composition covers every Stores member, and a dead queue drops
 * the user's cache.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { GOLDEN_DATA_DIR } from "@orbitutor/server/testing/fixtures.ts";

const FIXTURE = GOLDEN_DATA_DIR;
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pg-loader-"));
fs.cpSync(FIXTURE, TMP_DATA, { recursive: true });
process.env.LH_DATA_DIR = TMP_DATA;

const { startTestDb } = await import("./helpers/hosted-pg.ts");
const { memoryBlobs } = await import("./store-contract/chat-job-plugin-harness.ts");
const { snapshotOf } = await import("./store-contract/chat-records.ts");
const { desktopStores } = await import("../server/active-stores.ts");
const { configureUserDataLoader, ensureUserData, getLoadedUserData } = await import("../server/user-data.ts");
const { createPgUserDataLoader, USER_DATA_MODULES } = await import("../server/pg/user-data-loader.ts");
const { pgSyncModule } = await import("../server/pg/sync.ts");
const { pgChatModule, chatUpsert, createImageUploads } = await import("../server/pg/chats.ts");
const { pgJobModule, jobUpsert } = await import("../server/pg/jobs.ts");
const { pgPluginRecordModule } = await import("../server/pg/plugin-records.ts");
const { unavailableModule } = await import("../server/pg/unavailable.ts");
const { LeaseLostError } = await import("../server/pg/types.ts");
type TestDb = Awaited<ReturnType<typeof startTestDb>>;
type Blobs = ReturnType<typeof memoryBlobs>;

const OTHERS = unavailableModule(["graphStore", "sourceOrganizationStore", "settingsStore", "themeStore", "authStore", "promptOverrideStore", "practiceReviewStore",
	"customAuthStore", "fileAccessSettingsStore", "renderSettingsStore", "graphFormatStore"], "not under test");
const MODULES = [pgChatModule, pgJobModule, pgPluginRecordModule, pgSyncModule, OTHERS] as never;

let db: TestDb;
before(async () => { db = await startTestDb(); });
after(async () => {
	configureUserDataLoader(undefined);
	await db?.stop();
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function loaderFor(blobs: Blobs, extra: Partial<Parameters<typeof createPgUserDataLoader>[0]> = {}) {
	return createPgUserDataLoader({
		pool: db.appPool, fence: async () => {}, blobsFor: () => blobs, epochFor: () => 1,
		scratchDirFor: (userId) => path.join(TMP_DATA, "scratch", userId), modules: MODULES, ...extra,
	});
}

const fixtureFiles = (dir: string) => fs.readdirSync(path.join(FIXTURE, dir)).filter((f) => f.endsWith(".json")).sort();
const readFixture = (dir: string, file: string) => JSON.stringify(JSON.parse(fs.readFileSync(path.join(FIXTURE, dir, file), "utf8")));

describe("golden fixtures through Postgres", () => {
	it("chats and jobs read back exactly, and list exactly as the fs adapter lists them", async () => {
		await db.createUser("golden");
		const blobs = memoryBlobs();
		await db.asUser("golden", async (client) => {
			const uploads = createImageUploads(blobs);
			for (const file of fixtureFiles("chats")) await chatUpsert("golden", readFixture("chats", file), uploads)(client);
			for (const file of fixtureFiles("jobs")) await jobUpsert("golden", readFixture("jobs", file))(client);
		});
		const data = await loaderFor(blobs)("golden");
		const { chatStore, jobStore } = data.stores;
		for (const file of fixtureFiles("chats")) {
			const expected = readFixture("chats", file);
			const got = chatStore.getChat(file.slice(0, -5));
			assert.equal(JSON.stringify(got), expected, `${file} is byte-identical (key order included)`);
			assert.deepEqual(got, desktopStores.chatStore.getChat(file.slice(0, -5)));
		}
		assert.deepEqual(chatStore.listChats(), desktopStores.chatStore.listChats());
		const chatIds = new Set(fixtureFiles("jobs").map((file) => (JSON.parse(readFixture("jobs", file)) as { chatId: string }).chatId));
		for (const chatId of chatIds) assert.deepEqual(jobStore.listJobs(chatId), desktopStores.jobStore.listJobs(chatId));
		for (const file of fixtureFiles("jobs")) assert.equal(JSON.stringify(jobStore.getJob(file.slice(0, -5))), readFixture("jobs", file));
	});

	it("a fixture record rewritten through the store survives a reload unchanged", async () => {
		await db.createUser("golden-rewrite");
		const blobs = memoryBlobs();
		const loader = loaderFor(blobs);
		const source = JSON.parse(readFixture("chats", fixtureFiles("chats")[0]!));
		let data = await loader("golden-rewrite");
		const chat = data.stores.chatStore.createChat(source.title);
		data.stores.chatStore.saveMessages(chat.id, source.messages);
		data.stores.chatStore.saveTree(chat.id, source.tree);
		for (const turn of source.turns ?? []) data.stores.chatStore.appendTurnUsage(chat.id, turn);
		data.stores.chatStore.saveSettings(chat.id, source.settings);
		const before = JSON.stringify(data.stores.chatStore.getChat(chat.id));
		await data.dispose();
		data = await loader("golden-rewrite");
		assert.equal(JSON.stringify(data.stores.chatStore.getChat(chat.id)), before);
	});
});

describe("inline images", () => {
	it("bytes live in the blob store; rows hold references; the record reads back exactly", async () => {
		await db.createUser("pictures");
		const blobs = memoryBlobs();
		const loader = loaderFor(blobs);
		let data = await loader("pictures");
		const chat = data.stores.chatStore.createChat("Pictures");
		const snapshot = snapshotOf("snapshot bytes");
		const inline = Buffer.from("inline bytes").toString("base64");
		const messages = [{ id: "m1", role: "user", timestamp: 1, content: [{ type: "text", text: "see" }, { type: "image", data: inline, mimeType: "image/jpeg" }] }] as never;
		data.stores.chatStore.saveMessages(chat.id, messages);
		data.stores.chatStore.saveImageSnapshot(chat.id, snapshot.id, snapshot.image);
		const expected = JSON.stringify(data.stores.chatStore.getChat(chat.id));
		await data.flush();

		const row = await db.asUser("pictures", (c) => c.query<{ record: string }>("SELECT record::text AS record FROM chats WHERE id = $1", [chat.id]));
		assert.equal(row.rows[0]!.record.includes(inline), false, "no inline base64 in the row");
		assert.equal(row.rows[0]!.record.includes(snapshot.image.data), false);
		const images = await db.asUser("pictures", (c) => c.query("SELECT snapshot_id, mime, w, h, r2_key FROM chat_images WHERE chat_id = $1 ORDER BY mime", [chat.id]));
		const inlineSha = (await import("node:crypto")).createHash("sha256").update(Buffer.from("inline bytes")).digest("hex");
		assert.deepEqual(images.rows, [
			{ snapshot_id: inlineSha, mime: "image/jpeg", w: null, h: null, r2_key: `img/${inlineSha}` },
			{ snapshot_id: snapshot.id, mime: "image/png", w: 3, h: 2, r2_key: `img/${snapshot.id}` },
		]);
		assert.deepEqual([...blobs.objects.keys()].sort(), [`img/${inlineSha}`, `img/${snapshot.id}`].sort());
		assert.equal(Buffer.from(blobs.objects.get(`img/${snapshot.id}`)!.bytes).toString(), "snapshot bytes");
		assert.equal(blobs.objects.get(`img/${inlineSha}`)!.contentType, "image/jpeg");

		await data.dispose();
		data = await loader("pictures");
		assert.equal(JSON.stringify(data.stores.chatStore.getChat(chat.id)), expected);

		// Dropping the inline image from the messages drops its chat_images row.
		data.stores.chatStore.saveMessages(chat.id, []);
		await data.flush();
		const left = await db.asUser("pictures", (c) => c.query("SELECT snapshot_id FROM chat_images WHERE chat_id = $1", [chat.id]));
		assert.deepEqual(left.rows, [{ snapshot_id: snapshot.id }]);
	});

	it("a failed upload kills the queue before the row is written", async () => {
		await db.createUser("upload-fails");
		const blobs = memoryBlobs();
		const failing = { ...blobs, put: async () => { throw new Error("R2 is down"); } };
		const data = await loaderFor(failing)("upload-fails");
		const chat = data.stores.chatStore.createChat("Pictures");
		await data.flush();
		const snapshot = snapshotOf("never stored");
		data.stores.chatStore.saveImageSnapshot(chat.id, snapshot.id, snapshot.image);
		await assert.rejects(data.flush(), /R2 is down/);
		const row = await db.asUser("upload-fails", (c) => c.query<{ record: string }>("SELECT record::text AS record FROM chats WHERE id = $1", [chat.id]));
		assert.equal(row.rows[0]!.record.includes("imageSnapshots"), false);
	});

	it("a chat whose blob is missing reads as unreadable but can still be deleted", async () => {
		await db.createUser("lost-blob");
		const blobs = memoryBlobs();
		const loader = loaderFor(blobs);
		let data = await loader("lost-blob");
		const kept = data.stores.chatStore.createChat("Kept");
		const broken = data.stores.chatStore.createChat("Broken");
		const snapshot = snapshotOf("soon gone");
		data.stores.chatStore.saveImageSnapshot(broken.id, snapshot.id, snapshot.image);
		await data.dispose();
		blobs.objects.clear();
		const errors: unknown[] = [];
		const original = console.error;
		console.error = (...args: unknown[]) => { errors.push(args); };
		try { data = await loader("lost-blob"); } finally { console.error = original; }
		assert.equal(errors.length, 1);
		assert.equal(data.stores.chatStore.getChat(broken.id), null);
		assert.deepEqual(data.stores.chatStore.listChats().map((c) => c.id), [kept.id]);
		assert.throws(() => data.stores.chatStore.saveMessages(broken.id, []), /Chat not found/);
		assert.equal(data.stores.chatStore.deleteChat(broken.id), true);
		await data.flush();
		const rows = await db.asUser("lost-blob", (c) => c.query("SELECT id FROM chats"));
		assert.deepEqual(rows.rows, [{ id: kept.id }]);
	});
});

describe("users stay apart", () => {
	it("each user loads only their own rows; RLS hides the rest", async () => {
		await db.createUser("ann");
		await db.createUser("ben");
		const blobs = memoryBlobs();
		const loader = loaderFor(blobs);
		const ann = await loader("ann");
		const chat = ann.stores.chatStore.createChat("Ann's");
		ann.stores.jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "t" });
		ann.stores.pluginRecordStores.createPluginAgentRecordStore("/x/core-plugin-data/flashcards/agents").save({
			version: 1, id: "a1", definitionId: "helper", status: "idle", messages: [], pending: [], acceptedInputs: [],
			createdAt: "2026-10-31T00:00:00.000Z", updatedAt: "2026-10-31T00:00:00.000Z",
		} as never);
		await ann.flush();
		const ben = await loader("ben");
		assert.deepEqual(ben.stores.chatStore.listChats(), []);
		assert.equal(ben.stores.chatStore.getChat(chat.id), null);
		assert.deepEqual(ben.stores.jobStore.listJobs(chat.id), []);
		assert.deepEqual(ben.stores.pluginRecordStores.createPluginAgentRecordStore("/x/core-plugin-data/flashcards/agents").list(), []);
		for (const table of ["chats", "jobs", "plugin_agent_records"]) {
			const seen = await db.asUser("ben", (c) => c.query(`SELECT user_id FROM ${table}`));
			assert.equal(seen.rows.length, 0, table);
			const unscoped = await db.appPool.query(`SELECT user_id FROM ${table}`);
			assert.equal(unscoped.rows.length, 0, `${table}: no app.user_id, no rows`);
		}
		await assert.rejects(db.asUser("ben", (c) => c.query("INSERT INTO chats (user_id, id, kind, title, record) VALUES ('ann', 'x', 'teach', 't', '{}')")), /row-level security/);
	});
});

describe("composition", () => {
	it("the default module list provides every Stores member exactly once", async () => {
		await db.createUser("everything");
		const data = await loaderFor(memoryBlobs(), { modules: USER_DATA_MODULES })("everything");
		assert.deepEqual(Object.keys(data.stores).sort(), Object.keys(desktopStores).sort());
		for (const member of Object.keys(desktopStores) as (keyof typeof desktopStores)[]) {
			for (const method of Object.keys(desktopStores[member])) {
				assert.equal(typeof (data.stores[member] as unknown as Record<string, unknown>)[method], "function", `${member}.${method}`);
			}
		}
	});

	it("refuses a missing or doubly provided member", async () => {
		await db.createUser("composer");
		const blobs = memoryBlobs();
		await assert.rejects(loaderFor(blobs, { modules: [pgChatModule, pgJobModule, pgSyncModule, OTHERS] as never })("composer"), /No hosted adapter module provides pluginRecordStores/);
		await assert.rejects(loaderFor(blobs, { modules: [pgChatModule, pgChatModule, pgJobModule, pgPluginRecordModule, OTHERS] as never })("composer"), /Two hosted adapter modules provide chatStore/);
	});

	it("members without an installed adapter fail closed", async () => {
		await db.createUser("closed");
		const data = await loaderFor(memoryBlobs())("closed");
		assert.throws(() => data.stores.authStore.authVars(), /unavailable/);
		assert.equal(data.scratchDir, path.join(TMP_DATA, "scratch", "closed"));
	});
});

describe("a dead queue drops the user's cache", () => {
	it("a lost lease unregisters the loaded data and reports it", async () => {
		await db.createUser("evicted");
		let refuse = false;
		const deaths: [string, unknown][] = [];
		configureUserDataLoader(loaderFor(memoryBlobs(), {
			fence: async (_client, userId) => { if (refuse) throw new LeaseLostError(userId); },
			onQueueDead: (userId, error) => deaths.push([userId, error]),
		}));
		const data = await ensureUserData("evicted");
		assert.equal(getLoadedUserData("evicted"), data);
		refuse = true;
		data.stores.chatStore.createChat("Lost");
		await assert.rejects(data.flush(), LeaseLostError);
		assert.throws(() => getLoadedUserData("evicted"), /not loaded/);
		assert.equal(deaths.length, 1);
		assert.equal(deaths[0]![0], "evicted");
		assert.throws(() => data.stores.chatStore.createChat("After"), LeaseLostError, "writes to the dead cache fail");
		refuse = false;
		const reloaded = await ensureUserData("evicted");
		assert.deepEqual(reloaded.stores.chatStore.listChats(), [], "the next load reads the committed state");
	});
});
