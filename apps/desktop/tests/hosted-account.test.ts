/**
 * WS11 account lifecycle: GET /api/account/export and POST
 * /api/account/delete through the real route modules, withUser, Better Auth
 * sessions (mock OIDC), WS3's leases, WS2's Postgres loader and write queue
 * on a throwaway Postgres, and the filesystem blob driver.
 *
 *  - the export holds every store, the user's blobs, key names only, and
 *    nothing of another user;
 *  - after a delete: zero rows in every user table, zero objects under
 *    u/<id>/ and exports/<id>/ once the purge job ran, the old cookie is 401,
 *    another user's data is untouched, one audit entry without the IP;
 *  - a failed purge is retried; a live user's prefix is never purged.
 */
import "./helpers/next-async-storage.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { after, before, describe, it } from "node:test";
import { GOLDEN_DATA_DIR } from "@orbitutor/server/testing/fixtures.ts";

const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-account-")));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
process.env.ORBITUTOR_BLOB_DIR = path.join(directory, "blobs");
process.env.ORBITUTOR_SCRATCH_DIR = path.join(directory, "scratch");
delete process.env.R2_ENDPOINT;
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });

// Route modules first, before hosted mode turns on (the server barrel's boot
// reads desktop settings).
await import("./helpers/hosted-hooks.ts"); // first: the server package hooks (src/server/hosted/hooks.ts)
const exportRoute = await import("../app/api/account/export/route.ts");
const deleteRoute = await import("../app/api/account/delete/route.ts");
const { startTestDb } = await import("./helpers/hosted-pg.ts");
const { startMockOidc, USER_A, USER_B } = await import("../e2e/stack/mock-oidc.ts");
const { createHostedAuth, setAuthForTesting } = await import("../src/server/hosted/auth.ts");
const { SESSION_COOKIE_NAME } = await import("../src/server/hosted/request-guards.ts");
const { configureUserDataLoader, getLoadedUserData, unregisterUserData } = await import("../src/server/hosted/user-data.ts");
const { configureOwnershipForTests, heldEpoch, leaseTable } = await import("../src/server/hosted/ownership.ts");
const { leaseFence } = await import("../src/server/hosted/lease.ts");
const { blobsFor, configureBlobStore, createFsBlobStore } = await import("../src/server/hosted/blobs.ts");
const { userScratchDir } = await import("../src/server/hosted/scratch.ts");
const { stores } = await import("../src/server/hosted/active-stores.ts");
const { withUser } = await import("../src/server/hosted/with-user.ts");
const { requireUser } = await import("../src/server/hosted/user-context.ts");
const { createPgUserDataLoader } = await import("../src/store/pg/user-data-loader.ts");
const account = await import("../src/server/hosted/account.ts");
const { zipChunks } = await import("../src/server/hosted/zip.ts");
type TestDb = Awaited<ReturnType<typeof startTestDb>>;
type BlobStore = ReturnType<typeof createFsBlobStore>;

const BASE = "http://127.0.0.1:3998";
const SECRET = "sk-test-secret-value-do-not-export-0123456789";
const USER_C = { sub: "e2e-user-c", email: "carol@e2e.orbitutor.test", name: "Carol E2E", email_verified: true };
const IP = "198.51.100.42";
const GOLDEN = GOLDEN_DATA_DIR;
const PNG = Buffer.from("89504e470d0a1a0a-not-really-a-png", "utf8");

const env = (issuer: string) => ({
	ORBITUTOR_HOSTED: "1",
	ORBITUTOR_E2E: "1",
	NODE_ENV: "test",
	BETTER_AUTH_URL: BASE,
	BETTER_AUTH_SECRET: "test-better-auth-secret-0123456789abcdef0123456789",
	AUTH_PROVIDERS: "mock-oidc",
	MOCK_OIDC_ISSUER: issuer,
	MOCK_OIDC_CLIENT_ID: "orbitutor-e2e",
	MOCK_OIDC_CLIENT_SECRET: "orbitutor-e2e-secret",
	ORBITUTOR_KEK_V1: Buffer.alloc(32, 7).toString("base64"),
	ORBITUTOR_KEK_ACTIVE: "1",
});

// ── a minimal ZIP reader (central directory; CRC checked) ───────────────────

function unzip(buffer: Buffer): Map<string, Buffer> {
	const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
	assert.ok(eocd >= 0, "end of central directory");
	const count = buffer.readUInt16LE(eocd + 10);
	let p = buffer.readUInt32LE(eocd + 16);
	const out = new Map<string, Buffer>();
	for (let i = 0; i < count; i++) {
		assert.equal(buffer.readUInt32LE(p), 0x02014b50);
		const method = buffer.readUInt16LE(p + 10);
		const crc = buffer.readUInt32LE(p + 16);
		const compressed = buffer.readUInt32LE(p + 20);
		const size = buffer.readUInt32LE(p + 24);
		const nameLength = buffer.readUInt16LE(p + 28);
		const extraLength = buffer.readUInt16LE(p + 30);
		const commentLength = buffer.readUInt16LE(p + 32);
		const offset = buffer.readUInt32LE(p + 42);
		const name = buffer.toString("utf8", p + 46, p + 46 + nameLength);
		assert.equal(buffer.readUInt32LE(offset), 0x04034b50);
		const start = offset + 30 + buffer.readUInt16LE(offset + 26) + buffer.readUInt16LE(offset + 28);
		const raw = buffer.subarray(start, start + compressed);
		const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
		assert.equal(data.length, size, name);
		assert.equal(crc32(data) >>> 0, crc, `${name}: crc`);
		out.set(name, data);
		p += 46 + nameLength + extraLength + commentLength;
	}
	return out;
}

const jsonOf = (entries: Map<string, Buffer>, name: string) => JSON.parse(entries.get(name)?.toString("utf8") ?? "null") as unknown;

describe("zip writer", () => {
	it("round-trips deflated and stored entries with UTF-8 names, and refuses unsafe names", async () => {
		const chunks: Uint8Array[] = [];
		for await (const chunk of zipChunks([
			{ name: "a.json", data: Buffer.from('{"x":1}') },
			{ name: "files/ünï/código.bin", data: Buffer.from([0, 1, 2, 255]), compress: false },
			{ name: "empty.txt", data: new Uint8Array() },
		])) chunks.push(chunk);
		const entries = unzip(Buffer.concat(chunks));
		assert.deepEqual([...entries.keys()], ["a.json", "files/ünï/código.bin", "empty.txt"]);
		assert.deepEqual([...entries.get("files/ünï/código.bin")!], [0, 1, 2, 255]);
		for (const name of ["../x", "/abs", "a//b", "a\\b", ""]) {
			await assert.rejects(async () => { for await (const _ of zipChunks([{ name, data: new Uint8Array() }])) { /* drain */ } }, /Invalid zip entry name/, name);
		}
	});
});

describe("account export and delete (hosted)", () => {
	let db: TestDb;
	let oidc: Awaited<ReturnType<typeof startMockOidc>>;
	let saved: Record<string, string | undefined>;
	let fsStore: BlobStore;
	/** Fail every delete while set (a simulated R2 outage). */
	let failDeletes = false;
	const store: BlobStore = {
		kind: "fs",
		put: (...args) => fsStore.put(...args),
		get: (...args) => fsStore.get(...args),
		list: (...args) => fsStore.list(...args),
		presignPut: (...args) => fsStore.presignPut(...args),
		delete: async (key) => {
			if (failDeletes) throw new Error("simulated R2 outage");
			return fsStore.delete(key);
		},
	};

	before(async () => {
		db = await startTestDb();
		oidc = await startMockOidc();
		const vars = env(oidc.issuer);
		saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
		Object.assign(process.env, vars);
		setAuthForTesting(createHostedAuth({ env: vars, pool: db.appPool }));
		fsStore = createFsBlobStore(process.env.ORBITUTOR_BLOB_DIR!);
		configureBlobStore(store);
		account.configureAccountPool(db.appPool);
		configureOwnershipForTests({ db: () => db.appPool, recover: async () => {} });
		configureUserDataLoader(createPgUserDataLoader({
			pool: db.appPool,
			fence: leaseFence,
			blobsFor: (userId) => blobsFor(userId, store),
			epochFor: (userId) => heldEpoch(userId)!,
			scratchDirFor: (userId) => userScratchDir(userId),
		}));
	});

	after(async () => {
		account.stopPurgeSweeper();
		await account.kickPendingPurges();
		setAuthForTesting(undefined);
		configureUserDataLoader(undefined);
		configureBlobStore(undefined);
		account.configureAccountPool(undefined);
		for (const userId of [...leaseTable().held.keys()]) unregisterUserData(userId);
		configureOwnershipForTests({});
		for (const [k, v] of Object.entries(saved)) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
		await oidc.stop();
		await db.stop();
		fs.rmSync(directory, { recursive: true, force: true });
	});

	// ── browser + sign-in (as tests/hosted-auth.test.ts) ──────────────────────

	class Browser {
		cookies = new Map<string, string>();
		header() {
			return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
		}
		absorb(res: Response) {
			for (const raw of res.headers.getSetCookie()) {
				const [pair] = raw.split(";");
				const eq = pair!.indexOf("=");
				const name = pair!.slice(0, eq);
				const value = pair!.slice(eq + 1);
				if (value === "" || /max-age=0/i.test(raw)) this.cookies.delete(name);
				else this.cookies.set(name, value);
			}
		}
		async auth(pathname: string, json?: unknown) {
			const headers: Record<string, string> = { "fly-client-ip": IP };
			if (this.cookies.size) headers.cookie = this.header();
			if (json !== undefined) Object.assign(headers, { origin: BASE, "content-type": "application/json" });
			const { getAuth } = await import("../src/server/hosted/auth.ts");
			const res = await getAuth().handler(new Request(pathname.startsWith("http") ? pathname : `${BASE}${pathname}`, { method: json === undefined ? "GET" : "POST", headers, body: json === undefined ? undefined : JSON.stringify(json) }));
			this.absorb(res);
			return res;
		}
		request(pathname: string, init: { method?: string; body?: string; origin?: string | null } = {}) {
			const method = init.method ?? "GET";
			const headers: Record<string, string> = { cookie: this.header(), "fly-client-ip": IP };
			if (method !== "GET" && init.origin !== null) headers.origin = init.origin ?? BASE;
			if (init.body !== undefined) headers["content-type"] = "application/json";
			return new Request(`${BASE}${pathname}`, { method, headers, body: init.body });
		}
	}

	async function signIn(user: typeof USER_A): Promise<{ browser: Browser; userId: string }> {
		const browser = new Browser();
		const start = await browser.auth("/api/auth/sign-in/social", { provider: "mock-oidc", callbackURL: "/chat/new" });
		assert.equal(start.status, 200, await start.clone().text());
		const { url } = (await start.json()) as { url: string };
		oidc.nextUser(user);
		const authorize = await fetch(url, { redirect: "manual" });
		await authorize.arrayBuffer();
		await (await browser.auth(authorize.headers.get("location")!)).arrayBuffer();
		assert.ok(browser.cookies.get(SESSION_COOKIE_NAME), "signed in");
		const row = await db.ownerPool.query<{ id: string }>(`SELECT id FROM "user" WHERE email = $1`, [user.email]);
		return { browser, userId: row.rows[0]!.id };
	}

	const exportAs = (browser: Browser) => exportRoute.GET(browser.request("/api/account/export"), undefined);
	const deleteAs = (browser: Browser, body: unknown, origin?: string | null) =>
		deleteRoute.POST(browser.request("/api/account/delete", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), origin }), undefined);

	// ── seeding through the stores (real write path) ──────────────────────────

	const firstLine = (file: string) => JSON.parse(fs.readFileSync(path.join(GOLDEN, "graph", file), "utf8").split("\n")[0]!);
	const goldenJson = (file: string) => JSON.parse(fs.readFileSync(path.join(GOLDEN, file), "utf8"));

	const seedHandler = withUser(async (_request: Request, _context: unknown) => {
		const title = `${requireUser().userId}'s chat`;
		const chat = stores.chatStore.createChat(title);
		stores.chatStore.saveMessages(chat.id, [{ id: "m1", role: "user", timestamp: 1, content: [{ type: "text", text: "hello" }, { type: "image", data: PNG.toString("base64"), mimeType: "image/png" }] }] as never);
		stores.jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "t1" });
		stores.graphStore.appendNode(firstLine("nodes.jsonl"));
		stores.graphStore.appendChain(firstLine("chains.jsonl"));
		stores.graphStore.appendCheckpoint(firstLine("sessions.jsonl"));
		stores.graphStore.appendCoverage(firstLine("coverage.jsonl"));
		stores.graphStore.upsertSource(Object.values(goldenJson("graph/sources.json") as Record<string, never>)[0]!);
		stores.graphStore.writePositions({ n_465398b5356a: { x: 1, y: 2 } });
		stores.renderSettingsStore.writeRenderSettings(goldenJson("graph/render-settings.json"));
		stores.settingsStore.writeSettings(goldenJson("settings.json"));
		stores.promptOverrideStore.writeOverride("system-prompt.md", `custom base for ${title}`);
		stores.pluginRecordStores.createPluginAgentRecordStore("/x/core-plugin-data/flashcards/agents").save({
			version: 1, id: "a1", definitionId: "helper", status: "idle", messages: [], pending: [], acceptedInputs: [],
			createdAt: "2026-10-31T00:00:00.000Z", updatedAt: "2026-10-31T00:00:00.000Z",
		} as never);
		stores.authStore.setAuthVar("OPENAI_API_KEY", SECRET);
		return Response.json({ chatId: chat.id, title });
	});

	async function seed(browser: Browser, userId: string): Promise<{ chatId: string; title: string }> {
		const res = await seedHandler(browser.request("/api/seed", { method: "POST" }), undefined);
		assert.equal(res.status, 200, await res.clone().text());
		const uploadId = `u_${"a".repeat(31)}${userId.length % 10}`;
		await db.asUser(userId, (c) => c.query("INSERT INTO uploads (user_id, id, name, mime, size, r2_key, status) VALUES ($1, $2, 'notes.pdf', 'application/pdf', 4, $3, 'ready')", [userId, uploadId, `u/${userId}/uploads/${uploadId}/notes.pdf`]));
		await store.put(`u/${userId}/uploads/${uploadId}/notes.pdf`, Buffer.from("%PDF"), "application/pdf");
		await store.put(`u/${userId}/plugins/flashcards/deck.json`, Buffer.from(`{"deck":"${userId}"}`), "application/json");
		await store.put(`exports/${userId}/old.zip`, Buffer.from("old export"), "application/zip");
		return (await res.json()) as { chatId: string; title: string };
	}

	/** Every public table with a user column, and that column. */
	async function userTables(): Promise<{ table: string; column: string }[]> {
		const { rows } = await db.ownerPool.query<{ table_name: string; column_name: string }>(
			`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('user_id', 'userId') ORDER BY table_name`,
		);
		return rows.map((r) => ({ table: r.table_name, column: r.column_name }));
	}

	async function rowCounts(userId: string): Promise<Record<string, number>> {
		const out: Record<string, number> = {};
		for (const { table, column } of await userTables()) {
			const { rows } = await db.ownerPool.query<{ n: string }>(`SELECT count(*) AS n FROM "${table}" WHERE "${column}" = $1`, [userId]);
			out[table] = Number(rows[0]!.n);
		}
		const user = await db.ownerPool.query(`SELECT 1 FROM "user" WHERE id = $1`, [userId]);
		out.user = user.rowCount ?? 0;
		return out;
	}

	const objectsOf = async (userId: string) => [...await fsStore.list(`u/${userId}/`), ...await fsStore.list(`exports/${userId}/`)];

	/** Let the settle window pass for every queued purge. */
	const fastForwardPurges = () => db.ownerPool.query("UPDATE pending_purges SET created_at = now() - interval '1 hour', next_attempt_at = now()");

	let alice: { browser: Browser; userId: string; chat: { chatId: string; title: string } };
	let bob: { browser: Browser; userId: string; chat: { chatId: string; title: string } };

	it("every user table is either exported or deliberately excluded", async () => {
		const exported = new Set<string>(account.EXPORT_TABLES.map((t) => t.table));
		const excluded = new Set(Object.keys(account.EXPORT_EXCLUDED_TABLES));
		for (const { table } of await userTables()) assert.ok(exported.has(table) || excluded.has(table), `${table} is not classified for the export`);
	});

	it("desktop: both routes are not found", async () => {
		const savedHosted = process.env.ORBITUTOR_HOSTED;
		delete process.env.ORBITUTOR_HOSTED;
		try {
			assert.equal((await exportRoute.GET(new Request(`${BASE}/api/account/export`), undefined)).status, 404);
			assert.equal((await deleteRoute.POST(new Request(`${BASE}/api/account/delete`, { method: "POST", body: "{}" }), undefined)).status, 404);
		} finally {
			process.env.ORBITUTOR_HOSTED = savedHosted;
		}
	});

	it("export: a ZIP of every store and the user's blobs, key names only, nothing of another user", async () => {
		const a = await signIn(USER_A);
		alice = { ...a, chat: await seed(a.browser, a.userId) };
		const b = await signIn(USER_B);
		bob = { ...b, chat: await seed(b.browser, b.userId) };

		assert.equal((await exportRoute.GET(new Request(`${BASE}/api/account/export`), undefined)).status, 401, "no session");
		const res = await exportAs(alice.browser);
		assert.equal(res.status, 200, await res.clone().text());
		assert.equal(res.headers.get("content-type"), "application/zip");
		assert.match(res.headers.get("content-disposition") ?? "", /^attachment; filename="orbitutor-export-\d{4}-\d{2}-\d{2}\.zip"$/);
		assert.equal(res.headers.get("cache-control"), "no-store");
		const entries = unzip(Buffer.from(await res.arrayBuffer()));

		const manifest = jsonOf(entries, "manifest.json") as { format: string; version: number; userId: string; tables: Record<string, number>; files: number };
		assert.equal(manifest.format, "orbitutor-account-export");
		assert.equal(manifest.version, 1);
		assert.equal(manifest.userId, alice.userId);
		const accountJson = jsonOf(entries, "account.json") as { email: string; providers: { providerId: string }[] };
		assert.equal(accountJson.email, USER_A.email);
		assert.deepEqual(accountJson.providers.map((p) => p.providerId), ["mock-oidc"]);
		const keys = jsonOf(entries, "keys.json") as { name: string }[];
		assert.deepEqual(keys.map((k) => k.name), ["OPENAI_API_KEY"]);

		for (const { table } of account.EXPORT_TABLES) assert.ok(entries.has(`data/${table}.json`), table);
		const rows = (table: string) => jsonOf(entries, `data/${table}.json`) as Record<string, unknown>[];
		for (const table of ["settings", "chats", "chat_images", "jobs", "graph_nodes", "graph_chains", "graph_checkpoints", "graph_coverage", "graph_sources", "graph_positions", "graph_meta", "prompt_overrides", "plugin_agent_records", "uploads"]) {
			assert.ok(rows(table).length >= 1, `${table} has the seeded rows`);
			assert.equal(manifest.tables[table], rows(table).length);
		}
		assert.deepEqual(rows("chats").map((c) => c.title), [alice.chat.title]);
		assert.equal(rows("chats")[0]!.user_id, undefined, "no user_id column");
		const sha = createHash("sha256").update(PNG).digest("hex");
		assert.deepEqual(entries.get(`files/img/${sha}`), PNG, "chat image bytes");
		assert.equal(entries.get("files/plugins/flashcards/deck.json")?.toString(), `{"deck":"${alice.userId}"}`);
		assert.ok([...entries.keys()].some((name) => /^files\/uploads\/u_[0-9a-f]{32}\/notes\.pdf$/.test(name)));
		assert.equal(manifest.files, [...entries.keys()].filter((name) => name.startsWith("files/")).length);

		// No secret, ciphertext or data key; nothing of Bob's.
		const ciphertext = await db.ownerPool.query<{ ciphertext: Buffer }>("SELECT ciphertext FROM user_secrets WHERE user_id = $1", [alice.userId]);
		const all = Buffer.concat([...entries.values()]).toString("latin1");
		assert.equal(all.includes(SECRET), false, "no decrypted key");
		assert.equal(all.includes(ciphertext.rows[0]!.ciphertext.toString("base64")), false);
		assert.equal(all.includes(ciphertext.rows[0]!.ciphertext.toString("hex")), false);
		for (const word of ["ciphertext", "wrapped_dek", "accessToken", "refreshToken", "idToken"]) assert.equal(all.includes(word), false, word);
		assert.equal(entries.has("data/user_secrets.json") || entries.has("data/user_deks.json") || entries.has("data/session.json"), false);
		assert.equal(all.includes(bob.userId), false, "no trace of another user");
		assert.equal(all.includes(bob.chat.title), false);
	});

	it("delete: refuses a wrong confirmation, a bad body and a cross-site request", async () => {
		assert.equal((await deleteAs(alice.browser, { confirm: USER_B.email })).status, 400);
		assert.equal((await deleteAs(alice.browser, {})).status, 400);
		assert.equal((await deleteAs(alice.browser, "not json")).status, 400);
		assert.equal((await deleteAs(alice.browser, { confirm: USER_A.email }, "https://evil.example")).status, 403);
		assert.equal((await deleteAs(alice.browser, { confirm: USER_A.email }, null)).status, 403);
		assert.equal((await rowCounts(alice.userId)).user, 1, "nothing deleted");
	});

	it("delete: zero rows and objects for the user, old cookie 401, the other user untouched", async () => {
		const bobBefore = await rowCounts(bob.userId);
		const bobObjects = (await objectsOf(bob.userId)).sort();
		const aliceBefore = await rowCounts(alice.userId);
		for (const table of ["chats", "jobs", "graph_nodes", "settings", "user_secrets", "user_deks", "user_leases", "session", "account", "uploads"]) assert.ok(aliceBefore[table]! > 0, `${table} seeded`);
		assert.ok((await objectsOf(alice.userId)).length >= 4);
		const oldCookie = alice.browser.header();

		const res = await deleteAs(alice.browser, { confirm: `  ${USER_A.email.toUpperCase()} ` });
		assert.equal(res.status, 200, await res.clone().text());
		assert.deepEqual(await res.json(), { deleted: true });
		const cleared = res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=;`));
		assert.ok(cleared && /Max-Age=0/i.test(cleared), "the session cookie is cleared");

		// Local state is gone.
		assert.throws(() => getLoadedUserData(alice.userId), /not loaded/);
		assert.equal(leaseTable().held.has(alice.userId), false);
		assert.equal(fs.existsSync(userScratchDir(alice.userId)), false);

		// Zero rows in every user table (pending_purges and audit_log outlive the user by design).
		await account.kickPendingPurges();
		for (const [table, n] of Object.entries(await rowCounts(alice.userId))) {
			if (table === "pending_purges" || table === "audit_log") continue;
			assert.equal(n, 0, `${table} has no row for the deleted user`);
		}
		// The first purge emptied both prefixes but waits out the presign window.
		assert.deepEqual(await objectsOf(alice.userId), []);
		const queued = await db.ownerPool.query<{ prefix: string }>("SELECT prefix FROM pending_purges WHERE user_id = $1 ORDER BY prefix", [alice.userId]);
		assert.deepEqual(queued.rows.map((r) => r.prefix), [`exports/${alice.userId}/`, `u/${alice.userId}/`]);
		await fastForwardPurges();
		const report = await account.runPendingPurges();
		assert.deepEqual(report.purged.sort(), [`exports/${alice.userId}/`, `u/${alice.userId}/`]);
		assert.equal((await rowCounts(alice.userId)).pending_purges, 0);
		assert.deepEqual(await objectsOf(alice.userId), []);

		// One audit entry: the user id and a keyed IP hash, no address.
		const audit = await db.ownerPool.query<{ action: string; ip_hash: string }>("SELECT action, ip_hash FROM audit_log WHERE user_id = $1", [alice.userId]);
		assert.equal(audit.rows.length, 1);
		assert.equal(audit.rows[0]!.action, "account.deleted");
		assert.match(audit.rows[0]!.ip_hash, /^[0-9a-f]{64}$/);
		assert.notEqual(audit.rows[0]!.ip_hash, createHash("sha256").update(IP).digest("hex"), "keyed, not a bare hash");

		// The old cookie no longer authenticates.
		const stale = new Browser();
		stale.cookies.set(SESSION_COOKIE_NAME, oldCookie.split(`${SESSION_COOKIE_NAME}=`)[1]!.split(";")[0]!);
		assert.equal((await exportAs(stale)).status, 401);
		assert.equal((await deleteAs(stale, { confirm: USER_A.email })).status, 401);

		// Bob: same rows, same objects, still works.
		assert.deepEqual(await rowCounts(bob.userId), bobBefore);
		assert.deepEqual((await objectsOf(bob.userId)).sort(), bobObjects);
		const bobExport = await exportAs(bob.browser);
		assert.equal(bobExport.status, 200);
		assert.deepEqual((jsonOf(unzip(Buffer.from(await bobExport.arrayBuffer())), "data/chats.json") as { title: string }[]).map((c) => c.title), [bob.chat.title]);
	});

	it("the app role cannot read or write the purge queue and the audit log directly", async () => {
		for (const sql of ["SELECT * FROM pending_purges", "SELECT * FROM audit_log", "INSERT INTO audit_log (user_id, action) VALUES ('x', 'y')", "DELETE FROM pending_purges"]) {
			await assert.rejects(db.asUser(bob.userId, (c) => c.query(sql)), /permission denied/, sql);
		}
		await assert.rejects(db.asUser(bob.userId, (c) => c.query("SELECT purge_enqueue_user($1)", [alice.userId])), /outside the user's transaction/);
		await assert.rejects(db.appPool.query("SELECT audit_record($1, 'x', null)", [bob.userId]), /outside the user's transaction/);
	});

	it("purge: a failed attempt is retried later; a live user's prefix is never purged", async () => {
		const carol = await signIn(USER_C);
		await seed(carol.browser, carol.userId);
		failDeletes = true;
		const res = await deleteAs(carol.browser, { confirm: USER_C.email });
		assert.equal(res.status, 200, "the account is deleted even while object storage is down");
		await account.kickPendingPurges();
		assert.ok((await objectsOf(carol.userId)).length > 0, "objects remain while R2 fails");
		const failed = await db.ownerPool.query<{ attempts: number; last_error: string; due: boolean }>("SELECT attempts, last_error, next_attempt_at <= now() AS due FROM pending_purges WHERE user_id = $1", [carol.userId]);
		assert.equal(failed.rows.length, 2);
		for (const row of failed.rows) {
			assert.equal(row.attempts, 1);
			assert.match(row.last_error, /simulated R2 outage/);
			assert.equal(row.due, false, "backed off");
		}
		assert.deepEqual((await account.runPendingPurges()).failed, [], "nothing is due yet");

		failDeletes = false;
		await fastForwardPurges();
		const report = await account.runPendingPurges();
		assert.deepEqual(report.purged.sort(), [`exports/${carol.userId}/`, `u/${carol.userId}/`]);
		assert.deepEqual(await objectsOf(carol.userId), []);
		assert.equal((await rowCounts(carol.userId)).pending_purges, 0);

		// A purge row naming a live user (never written by the app) is not claimed.
		await db.ownerPool.query("INSERT INTO pending_purges (user_id, prefix) VALUES ($1, $2)", [bob.userId, `u/${bob.userId}/`]);
		const bobObjects = (await objectsOf(bob.userId)).sort();
		assert.deepEqual(await account.runPendingPurges(), { purged: [], settling: [], failed: [] });
		assert.deepEqual((await objectsOf(bob.userId)).sort(), bobObjects);
		await db.ownerPool.query("DELETE FROM pending_purges WHERE user_id = $1", [bob.userId]);
	});

	it("retry delays double from 30 s up to an hour", () => {
		assert.deepEqual([0, 1, 2, 3, 6, 7, 50].map(account.purgeRetryDelaySeconds), [30, 60, 120, 240, 1920, 3600, 3600]);
	});
});
