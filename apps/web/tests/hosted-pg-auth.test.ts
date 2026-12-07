/**
 * The hosted Postgres AuthStore (WS4, src/store/pg/auth.ts): secrets are
 * envelope-encrypted on write, decrypted into memory on load, and never
 * stored in plaintext; RLS keeps users apart.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { CUSTOM_PROVIDER } from "@orbitutor/core/auth-keys";
import { CUSTOM_AUTH_BINDING } from "@orbitutor/core/custom-provider-auth";
import { KekRing } from "../src/server/hosted/crypto.ts";
import { createPgAuthModule, pgAuthModule } from "../src/store/pg/auth.ts";
import { startTestDb, type TestDb } from "./helpers/hosted-pg.ts";
import { noBlobs, testWriteQueue } from "./helpers/pg-write-queue.ts";

let db: TestDb;
const kek = randomBytes(32);
const ring = new KekRing(new Map([[1, kek]]), 1);
const auth = createPgAuthModule(() => ring);

before(async () => { db = await startTestDb(); });
after(async () => { await db?.stop(); });

const secret = (label: string) => `sk-test-${label}-${randomBytes(20).toString("hex")}`;

async function open(userId: string, module = auth) {
	const snapshot = await db.asUser(userId, (client) => module.load(client, userId));
	const queue = testWriteQueue(db, userId);
	return { stores: module.create(snapshot, { userId, queue, blobs: noBlobs }), queue, snapshot };
}

/** Every form a leaked key could take in a dump or a row's text. */
function encodings(value: string): string[] {
	const buf = Buffer.from(value, "utf8");
	return [value, buf.toString("base64"), buf.toString("hex"), value.slice(8, 32)];
}

describe("pg auth store", () => {
	it("exports the module name WS2a's composite loader imports", () => {
		assert.equal(typeof pgAuthModule.load, "function");
		assert.equal(typeof pgAuthModule.create, "function");
	});

	it("creates the data key with the first secret and round-trips through a reload", async () => {
		await db.createUser("alice");
		const first = await open("alice");
		assert.equal(first.snapshot.dek, undefined);
		assert.deepEqual(first.stores.authStore.authVars(), {});
		const key = secret("alice");
		first.stores.authStore.setAuthVar("OPENAI_API_KEY", key);
		first.stores.authStore.setAuthVar("TAVILY_API_KEY", "tvly-1");
		assert.equal(first.stores.authStore.authVars().OPENAI_API_KEY, key, "reads are served from memory before the flush");
		await first.queue.flush();
		const deks = await db.ownerPool.query("SELECT kek_version FROM user_deks WHERE user_id = 'alice'");
		assert.deepEqual(deks.rows, [{ kek_version: 1 }]);

		const again = await open("alice");
		assert.deepEqual(again.stores.authStore.authVars(), { OPENAI_API_KEY: key, TAVILY_API_KEY: "tvly-1" });
		again.stores.authStore.deleteAuthVar("TAVILY_API_KEY");
		again.stores.authStore.deleteAuthVar("NOT_THERE");
		await again.queue.flush();
		assert.deepEqual((await open("alice")).stores.authStore.authVars(), { OPENAI_API_KEY: key });
	});

	it("keeps the custom endpoint pair atomic and strict, and refuses it through the ordinary API", async () => {
		await db.createUser("carol");
		const { stores, queue } = await open("carol");
		assert.throws(() => stores.authStore.setAuthVar(CUSTOM_PROVIDER.envVar, "x"), /custom endpoint editor/);
		assert.throws(() => stores.authStore.deleteAuthVar(CUSTOM_AUTH_BINDING), /custom endpoint editor/);
		const binding = { version: 1 as const, id: "a".repeat(32), baseUrl: "https://models.example/v1", authMode: "apiKey" as const, fileKeyBaseUrl: "https://models.example/v1" };
		const key = secret("custom");
		stores.customAuthStore.writeCustomAuth(binding, key);
		await queue.flush();
		const loaded = (await open("carol")).stores.customAuthStore.readCustomAuth();
		assert.deepEqual(loaded.binding, binding);
		assert.equal(loaded.fileKey(), key);

		const cleared = await open("carol");
		cleared.stores.customAuthStore.writeCustomAuth(undefined, undefined);
		await cleared.queue.flush();
		const none = (await open("carol")).stores.customAuthStore.readCustomAuth();
		assert.equal(none.binding, undefined);
		assert.equal(none.fileKey(), undefined);
		const rows = await db.ownerPool.query("SELECT count(*)::int AS n FROM user_secrets WHERE user_id = 'carol'");
		assert.equal(rows.rows[0].n, 0);
	});

	it("stores no plaintext: neither pg_dump nor a text scan of the rows finds a key or the KEK", async () => {
		await db.createUser("dave");
		await db.createUser("erin");
		const shared = secret("shared");
		const own = secret("dave");
		const custom = secret("custom-dave");
		const dave = await open("dave");
		dave.stores.authStore.setAuthVar("OPENROUTER_API_KEY", shared);
		dave.stores.authStore.setAuthVar("ANTHROPIC_API_KEY", own);
		dave.stores.customAuthStore.writeCustomAuth({ version: 1, id: "b".repeat(32), baseUrl: "https://e.example/v1", authMode: "apiKey", fileKeyBaseUrl: "https://e.example/v1" }, custom);
		const erin = await open("erin");
		erin.stores.authStore.setAuthVar("OPENROUTER_API_KEY", shared);
		await Promise.all([dave.queue.flush(), erin.queue.flush()]);

		const dump = await db.cluster.dump("orbitutor");
		assert.ok(dump.includes("user_secrets"), "the dump covers the secrets table");
		for (const value of [shared, own, custom]) for (const form of encodings(value)) assert.equal(dump.includes(form), false, `dump leaks ${form.slice(0, 12)}…`);
		assert.equal(dump.includes(kek.toString("hex")), false);
		assert.equal(dump.includes(kek.toString("base64")), false);
		for (const table of ["user_deks", "user_secrets"]) {
			for (const value of [shared, own, custom]) {
				const hits = await db.ownerPool.query(`SELECT count(*)::int AS n FROM ${table} t WHERE t::text LIKE '%' || $1 || '%'`, [value]);
				assert.equal(hits.rows[0].n, 0, `${table} holds ${value.slice(0, 12)}…`);
			}
		}
		const same = await db.ownerPool.query("SELECT encode(ciphertext, 'hex') AS c FROM user_secrets WHERE name = 'OPENROUTER_API_KEY' AND user_id IN ('dave', 'erin')");
		assert.equal(same.rows.length, 2);
		assert.notEqual(same.rows[0].c, same.rows[1].c, "the same key value encrypts differently per user");
	});

	it("RLS: a user's transaction sees only their own rows", async () => {
		await db.createUser("frank");
		await db.createUser("grace");
		const frank = await open("frank");
		frank.stores.authStore.setAuthVar("GROQ_API_KEY", secret("frank"));
		await frank.queue.flush();
		const seen = await db.asUser("grace", (c) => c.query("SELECT user_id FROM user_secrets UNION ALL SELECT user_id FROM user_deks"));
		assert.equal(seen.rows.filter((r) => r.user_id === "frank").length, 0);
		// Loading frank's id inside grace's transaction finds nothing (no cross-read).
		const snapshot = await db.asUser("grace", (c) => auth.load(c, "frank"));
		assert.equal(snapshot.vars.size, 0);
	});

	it("fails the load on a wrong KEK, a row copied to another name, or a tampered ciphertext", async () => {
		await db.createUser("heidi");
		const heidi = await open("heidi");
		heidi.stores.authStore.setAuthVar("MISTRAL_API_KEY", secret("heidi"));
		await heidi.queue.flush();
		const otherRing = new KekRing(new Map([[1, randomBytes(32)]]), 1);
		await assert.rejects(open("heidi", createPgAuthModule(() => otherRing)), /data key could not be unwrapped/);

		await db.ownerPool.query("INSERT INTO user_secrets (user_id, name, ciphertext, nonce) SELECT user_id, 'GROQ_API_KEY', ciphertext, nonce FROM user_secrets WHERE user_id = 'heidi' AND name = 'MISTRAL_API_KEY'");
		await assert.rejects(open("heidi"), /secret could not be decrypted/);
		await db.ownerPool.query("DELETE FROM user_secrets WHERE user_id = 'heidi' AND name = 'GROQ_API_KEY'");
		await db.ownerPool.query("UPDATE user_secrets SET ciphertext = set_byte(ciphertext, 3, get_byte(ciphertext, 3) # 1) WHERE user_id = 'heidi'");
		await assert.rejects(open("heidi"), /secret could not be decrypted/);
	});

	it("refuses secrets with no data key", async () => {
		await db.createUser("ivan");
		await db.ownerPool.query("INSERT INTO user_secrets (user_id, name, ciphertext, nonce) VALUES ('ivan', 'X', '\\x01', '\\x00')");
		await assert.rejects(open("ivan"), /without a data key/);
	});
});
