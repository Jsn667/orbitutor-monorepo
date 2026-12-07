/**
 * Hosted integration (WS14): the real pieces wired by bootHosted(), on a
 * throwaway Postgres. A user signs in (Better Auth + mock OIDC), every
 * request goes through withUser (session → lease → the Postgres user-data
 * loader → runAsUser → flush). The user connects the fake model with a key,
 * creates a chat and runs a turn; then the user is evicted (the ordered
 * unload: runtime, plugin sync, flush, lease release, secrets, scratch) and
 * the next request reloads everything from Postgres under a new epoch.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { AUTH_PROVIDER_ENV_VARS } from "@orbitutor/core/auth-keys";

const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-integration-")));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
process.env.ORBITUTOR_SCRATCH_DIR = path.join(directory, "scratch");
process.env.ORBITUTOR_BLOB_DIR = path.join(directory, "blobs");
process.env.ORBITUTOR_KEK_V1 = Buffer.from("test-kek-v1-0123456789abcdef0123").toString("base64");
process.env.ORBITUTOR_KEK_ACTIVE = "1";
delete process.env.R2_ENDPOINT;
// Hosted boot refuses machine-wide model keys and proxies.
for (const name of [...AUTH_PROVIDER_ENV_VARS, "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) delete process.env[name];
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });

await import("./helpers/hosted-hooks.ts"); // first: the server package hooks (src/server/hosted/hooks.ts)
const { startTestDb } = await import("./helpers/hosted-pg.ts");
const { startHostedSessions } = await import("./helpers/hosted-session.ts");
const { startFakeProvider } = await import("@orbitutor/server/testing/helpers/fake-openai-provider.ts");
const { USER_A, USER_B } = await import("../e2e/stack/mock-oidc.ts");

const REPLY = "Vectors have a size and a direction.";

describe("hosted integration: pg loader + leases + session + withUser", () => {
	let db: Awaited<ReturnType<typeof startTestDb>>;
	let sessions: Awaited<ReturnType<typeof startHostedSessions>>;
	let model: Awaited<ReturnType<typeof startFakeProvider>>;
	let routes: Awaited<ReturnType<typeof loadRoutes>>;

	async function loadRoutes() {
		return {
			chats: await import("../app/api/chats/route.ts"),
			chat: await import("../app/api/chats/[id]/route.ts"),
			turn: await import("../app/api/chat/route.ts"),
			stream: await import("../app/api/chats/[id]/stream/route.ts"),
			customProvider: await import("../app/api/custom-provider/route.ts"),
			settings: await import("../app/api/settings/[section]/route.ts"),
			plugins: await import("../app/api/plugins/route.ts"),
			plugin: await import("../app/api/plugins/[id]/route.ts"),
			ownership: await import("../src/server/hosted/ownership.ts"),
			userData: await import("../src/server/hosted/user-data.ts"),
			boot: await import("../src/server/hosted/boot.ts"),
		};
	}

	before(async () => {
		db = await startTestDb();
		process.env.DATABASE_URL = db.appUrl;
		model = await startFakeProvider({ script: { prober: [{ text: REPLY, chunkSize: 6, chunkDelayMs: 30 }], teacher: [{ text: REPLY, chunkSize: 6, chunkDelayMs: 30 }] } });
		process.env.ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN = new URL(model.baseUrl).origin;
		sessions = await startHostedSessions(db); // sets ORBITUTOR_HOSTED=1, ORBITUTOR_E2E=1, NODE_ENV=test
		routes = await loadRoutes();
		routes.boot.bootHosted();
		// The real lease table on the test database; no timers in a test.
		routes.ownership.configureOwnershipForTests({ db: () => db.appPool });
	});

	after(async () => {
		routes?.userData.configureUserDataLoader(undefined);
		routes?.ownership.configureUnloadHooks(undefined);
		await sessions?.stop();
		await model?.close();
		await db?.stop();
		fs.rmSync(directory, { recursive: true, force: true });
	});

	async function readTurn(response: Response): Promise<string> {
		const text = await response.text();
		let out = "";
		for (const line of text.split("\n")) {
			if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
			// The turn wire carries pi agent events; message updates are snapshots.
			const event = JSON.parse(line.slice(6)) as { type?: string; message?: { role?: string; content?: Array<{ type: string; text?: string }> } };
			if ((event.type === "message_update" || event.type === "message_end") && event.message?.role === "assistant") {
				out = (event.message.content ?? []).filter((part) => part.type === "text").map((part) => part.text ?? "").join("");
			}
		}
		return out;
	}

	it("signs in, runs a turn on the fake model, survives eviction and reloads intact from Postgres", async () => {
		const alice = await sessions.signIn(USER_A);
		const bob = await sessions.signIn(USER_B);

		const cp = await routes.customProvider.GET(alice.request("/api/custom-provider"));
		assert.equal(cp.status, 200);
		const key = "sk-integration-alice-0123456789";
		const connect = await routes.customProvider.POST(alice.request("/api/custom-provider", { json: { baseUrl: model.baseUrl, authMode: "apiKey", key }, headers: { "if-match": cp.headers.get("etag") ?? "" } }));
		assert.equal(connect.status, 200, await connect.clone().text());
		const slot = (id: string) => ({ model: { provider: "custom", id } });
		const slots = await routes.settings.PUT(alice.request("/api/settings/models", { method: "PUT", json: { strong: slot("fake-strong"), cheap: slot("fake-cheap"), vision: slot("fake-cheap") } }), { params: Promise.resolve({ section: "models" }) });
		assert.equal(slots.status, 200, await slots.clone().text());

		const created = await routes.chats.POST(alice.request("/api/chats", { json: { title: "Integration" } }));
		assert.equal(created.status, 200);
		const { id: chatId } = (await created.json()) as { id: string };
		const params = { params: Promise.resolve({ id: chatId }) };
		const ack = await routes.turn.POST(alice.request("/api/chat", { json: { chatId, input: { type: "text", text: "What is a vector?" } } }));
		assert.equal(ack.status, 200, await ack.clone().text());
		const streamed = await routes.stream.GET(alice.request(`/api/chats/${chatId}/stream`), params);
		const body = await streamed.clone().text();
		const debug = async () => `ack ${await ack.clone().text()}\nstream ${body}\nrequests ${model.requests.length} unscripted ${model.unscripted.length}\nrecord ${(await (await routes.chat.GET(alice.request(`/api/chats/${chatId}`), params)).text()).slice(0, 3000)}`;
		const streamedText = await readTurn(streamed);
		if (streamedText !== REPLY) assert.fail(await debug());
		// PLAN durability: the stream ended, so the finished turn is already in
		// Postgres — no polling, no extra flush.
		const durable = await db.asUser(alice.userId, (c) => c.query("SELECT record::text AS record FROM chats WHERE user_id = $1 AND id = $2", [alice.userId, chatId]));
		assert.ok(String(durable.rows[0]?.record).includes(REPLY), "the reply was committed before the stream ended");
		const teacher = model.requests.find((r) => r.role === "prober" || r.role === "teacher");
		assert.ok(teacher, "the fake model served the turn");

		// The turn settled: wait until the record holds the reply (persisted, flushed).
		let record = "";
		for (let i = 0; i < 100 && !record.includes(REPLY); i++) {
			record = await (await routes.chat.GET(alice.request(`/api/chats/${chatId}`), params)).text();
			if (!record.includes(REPLY)) await new Promise((r) => setTimeout(r, 50));
		}
		assert.ok(record.includes(REPLY), "the reply is in the record");
		// The write-behind queue drains on its own right after the settle.
		await routes.userData.getLoadedUserData(alice.userId).flush();
		const rows = await db.asUser(alice.userId, (c) => c.query("SELECT record::text AS record FROM chats WHERE user_id = $1 AND id = $2", [alice.userId, chatId]));
		assert.ok(String(rows.rows[0]?.record).includes(REPLY), "the reply is in Postgres");
		const epochBefore = routes.ownership.heldEpoch(alice.userId);
		assert.ok(epochBefore !== undefined);

		// The plugin catalog carries no machine path (PATHS.data, scratch).
		const catalogResponse = await (routes.plugins.GET as unknown as (request: Request) => Promise<Response>)(alice.request("/api/plugins"));
		const catalog = await catalogResponse.text();
		assert.equal(catalogResponse.status, 200, catalog.slice(0, 500));
		assert.ok(Array.isArray((JSON.parse(catalog) as { plugins?: unknown }).plugins));
		assert.equal("directory" in (JSON.parse(catalog) as object), false, catalog.slice(0, 500));
		assert.equal(catalog.includes(directory), false, "no temp/scratch path in the catalog");

		// Plugin enable/disable state is durable: flip one plugin, it survives eviction.
		const listed = (JSON.parse(catalog) as { plugins: Array<{ id: string; enabled: boolean }> }).plugins;
		assert.ok(listed.length > 0, "core plugins are listed");
		const flipped = { id: listed[0]!.id, enabled: !listed[0]!.enabled };
		const toggle = await routes.plugin.PUT(alice.request(`/api/plugins/${flipped.id}`, { method: "PUT", json: { enabled: flipped.enabled } }), { params: Promise.resolve({ id: flipped.id }) });
		assert.equal(toggle.status, 200, await toggle.clone().text());
		const pluginsState = async () => ((await (await (routes.plugins.GET as unknown as (request: Request) => Promise<Response>)(alice.request("/api/plugins"))).json()) as { plugins: Array<{ id: string; enabled: boolean }> }).plugins.find((p) => p.id === flipped.id)?.enabled;
		assert.equal(await pluginsState(), flipped.enabled);

		// Another user sees none of it.
		assert.equal((await routes.chat.GET(bob.request(`/api/chats/${chatId}`), params)).status, 404);
		const bobList = await (await (routes.chats.GET as unknown as (request: Request) => Promise<Response>)(bob.request("/api/chats"))).text();
		assert.equal(bobList.includes(chatId), false);

		// Evict: the ordered unload, then the lease is released.
		await routes.ownership.machineControl().evict(alice.userId, "idle");
		assert.equal(routes.ownership.heldEpoch(alice.userId), undefined, "the lease is released");
		assert.throws(() => routes.userData.getLoadedUserData(alice.userId), /not loaded/);
		assert.equal(fs.existsSync(path.join(process.env.ORBITUTOR_SCRATCH_DIR!, alice.userId)), false, "the scratch dir is gone");

		// The next request claims a new epoch and reloads from Postgres.
		const reloaded = await routes.chat.GET(alice.request(`/api/chats/${chatId}`), params);
		assert.equal(reloaded.status, 200);
		assert.ok((await reloaded.text()).includes(REPLY), "history reloaded from Postgres");
		assert.ok(routes.ownership.heldEpoch(alice.userId)! > epochBefore!, "a new lease epoch");
		assert.equal(await pluginsState(), flipped.enabled, "plugin enable/disable state survived the machine change");
		const keyState = (await (await routes.customProvider.GET(alice.request("/api/custom-provider"))).json()) as { keyPresent: boolean; baseUrl: string };
		assert.equal(keyState.keyPresent, true, "the encrypted key reloaded");
		assert.equal(keyState.baseUrl, model.baseUrl);
		const dump = await db.ownerPool.query("SELECT ciphertext FROM user_secrets");
		assert.equal(JSON.stringify(dump.rows).includes(key), false, "no plaintext key at rest");
	});
});
