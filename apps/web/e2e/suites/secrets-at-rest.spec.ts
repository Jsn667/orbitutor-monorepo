/**
 * Secrets at rest (WS4): no plaintext BYOK key anywhere in Postgres (dump
 * and live SELECT), per-user envelope encryption, masked-only API answers,
 * and no key in the server logs.
 */
import { BYOK_KEY_ID, KEK_V1, PG_ROLES } from "../contracts.ts";
import { expect, test, USER_A, USER_B } from "../fixtures.ts";
import { connectFakeModel, fakeByokKey } from "../lib/hosted-user.ts";
import { signIn, type ApiClient } from "../lib/http-client.ts";
import { waitsOn } from "../lib/product-gates.ts";

/** The forms a leaked key could take in a dump. */
function encodings(secret: string): string[] {
	const buf = Buffer.from(secret, "utf8");
	return [secret, buf.toString("base64"), buf.toString("base64url"), buf.toString("hex"), `\\x${buf.toString("hex")}`, secret.slice(8, 40)];
}

test.describe("secrets at rest", () => {
	waitsOn(test, "WS2", "WS4");

	let a: ApiClient;
	let b: ApiClient;
	const keyA = fakeByokKey("rest-a");
	const customA = fakeByokKey("rest-custom-a");
	const shared = fakeByokKey("same-for-both");

	test.beforeAll(async ({ stack }) => {
		a = (await signIn(stack.url, stack.oidc, USER_A)).client;
		b = (await signIn(stack.url, stack.oidc, USER_B)).client;
		await connectFakeModel(a, stack.model.baseUrl, customA);
		expect((await a.json(`/api/keys/${BYOK_KEY_ID}`, { method: "PUT", json: { value: keyA } })).status).toBe(200);
		expect((await a.json("/api/keys/OPENROUTER_API_KEY", { method: "PUT", json: { value: shared } })).status).toBe(200);
		expect((await b.json("/api/keys/OPENROUTER_API_KEY", { method: "PUT", json: { value: shared } })).status).toBe(200);
	});

	test("pg_dump contains no plaintext or trivially encoded key, nor the KEK", async ({ stack }) => {
		const dump = await stack.pg.dump(PG_ROLES.database);
		expect(dump.length).toBeGreaterThan(1000);
		for (const secret of [keyA, customA, shared]) for (const form of encodings(secret)) expect(dump.includes(form), `dump leaks ${form.slice(0, 16)}…`).toBe(false);
		expect(dump.includes(KEK_V1)).toBe(false);
		expect(dump.includes(Buffer.from(KEK_V1, "base64").toString("hex"))).toBe(false);
	});

	test("a full-text SELECT over every table finds no key", async ({ stack }) => {
		const tables = (await stack.pg.sql("SELECT quote_ident(schemaname) || '.' || quote_ident(tablename) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')", PG_ROLES.database)).split("\n").filter(Boolean);
		expect(tables.length).toBeGreaterThan(0);
		for (const table of tables) {
			for (const secret of [keyA, customA, shared]) {
				const hits = await stack.pg.sql(`SELECT count(*) FROM ${table} t WHERE t::text LIKE '%' || '${secret}' || '%'`, PG_ROLES.database);
				expect(hits, `${table} holds a plaintext key`).toBe("0");
			}
		}
	});

	test("envelope encryption: a wrapped DEK per user, distinct ciphertexts for the same key value", async ({ stack }) => {
		const deks = await stack.pg.sql("SELECT count(*) || ':' || count(DISTINCT wrapped_dek) || ':' || min(kek_version) FROM user_deks", PG_ROLES.database);
		const [count, distinct, version] = deks.split(":");
		expect(Number(count)).toBeGreaterThanOrEqual(2);
		expect(distinct).toBe(count);
		expect(version).toBe("1");
		const rows = (await stack.pg.sql("SELECT encode(ciphertext, 'hex') || ':' || encode(nonce, 'hex') FROM user_secrets WHERE name = 'OPENROUTER_API_KEY'", PG_ROLES.database)).split("\n");
		expect(rows).toHaveLength(2);
		expect(rows[0]).not.toBe(rows[1]);
	});

	test("the app role cannot read another user's secret rows (RLS)", async ({ stack }) => {
		const other = await stack.pg.sql(`SET ROLE ${PG_ROLES.app}; SET app.user_id = 'nobody'; SELECT count(*) FROM user_secrets`, PG_ROLES.database);
		expect(other.trim().split("\n").at(-1)).toBe("0");
	});

	test("the keys API answers masked values only", async () => {
		const res = await a.request("/api/keys");
		const text = await res.text();
		expect(res.status).toBe(200);
		for (const secret of [keyA, shared, customA]) expect(text.includes(secret.slice(8))).toBe(false);
		const row = (JSON.parse(text) as { keys: Array<{ id: string; masked: string | null }> }).keys.find((k) => k.id === BYOK_KEY_ID);
		expect(row?.masked).toMatch(new RegExp(`^…${keyA.slice(-4)}`));
		const custom = await (await a.request("/api/custom-provider")).text();
		expect(custom.includes(customA.slice(8))).toBe(false);
	});

	test("B's keys API shows nothing of A's keys", async () => {
		const text = await (await b.request("/api/keys")).text();
		expect(text.includes(`…${keyA.slice(-4)}`)).toBe(false);
	});

	test("server logs never print a key", async ({ stack }) => {
		for (const instance of stack.instances) for (const secret of [keyA, customA, shared]) expect(instance.log().includes(secret), instance.id).toBe(false);
	});
});
