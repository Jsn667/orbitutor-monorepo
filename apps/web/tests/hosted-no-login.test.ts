/**
 * Staging without sign-in (server/no-login.ts, ORBITUTOR_STAGING_NO_LOGIN):
 * the boot guard (exactly "1", loopback BETTER_AUTH_URL only), provider
 * selection (AUTH_PROVIDERS not read, no Google credentials needed), the Host
 * check, and request resolution on a throwaway Postgres: every request is
 * the one staging user, a real "user" row created once (also under
 * concurrent first requests) and recreated with a new id after a deletion,
 * through withUser, the lease and proxy.ts like a signed-in user. With the
 * mode off nothing changes (tests/hosted-auth.test.ts).
 */
import "./helpers/hosted-hooks.ts"; // first: the web app's hooks (server/hooks.ts)
import "./helpers/next-async-storage.ts";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "../proxy.ts";
import { desktopStores } from "../server/active-stores.ts";
import { assertHostedAuthConfig, enabledProviders, signInButtons } from "../server/auth-providers.ts";
import { createHostedAuth, getSession, setAuthForTesting } from "../server/auth.ts";
import { HOSTED_ENV_VARS } from "../server/env.ts";
import { isLoopbackOrigin, NO_LOGIN_ENV, NO_LOGIN_HOST_REFUSAL, NO_LOGIN_SESSION_ID, NO_LOGIN_USER, noLoginEnabled, noLoginHostRefusal } from "../server/no-login.ts";
import { configureOwnershipForTests, leaseTable } from "../server/ownership.ts";
import { requireUser } from "../server/user-context.ts";
import { configureUserDataLoader, unregisterUserData } from "../server/user-data.ts";
import { withUser } from "../server/with-user.ts";
import { startTestDb, type TestDb } from "./helpers/hosted-pg.ts";
import { createInMemoryUserDataLoader, inMemoryStores } from "./helpers/in-memory-user-data.ts";

const BASE = "http://localhost:3997";
const HOST = "localhost:3997";
const ON = { [NO_LOGIN_ENV]: "1", BETTER_AUTH_URL: BASE };
const PRODUCTION_URL = "https://app.orbitutor.com";

describe("no-login guard", () => {
	it("is off unless the variable is set, and only 1 turns it on", () => {
		assert.equal(noLoginEnabled({}), false);
		assert.equal(noLoginEnabled({ [NO_LOGIN_ENV]: "", BETTER_AUTH_URL: PRODUCTION_URL }), false);
		assert.equal(noLoginEnabled(ON), true);
		for (const value of ["true", "yes", "0", " 1"]) {
			assert.throws(() => noLoginEnabled({ ...ON, [NO_LOGIN_ENV]: value }), /ORBITUTOR_STAGING_NO_LOGIN must be 1 or unset/, value);
		}
		assert.ok((HOSTED_ENV_VARS as readonly string[]).includes(NO_LOGIN_ENV));
	});

	it("refuses to run unless BETTER_AUTH_URL is a loopback origin", () => {
		for (const url of ["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000", "https://localhost", "http://LOCALHOST:3000/"]) {
			assert.equal(isLoopbackOrigin(url), true, url);
			assert.equal(noLoginEnabled({ ...ON, BETTER_AUTH_URL: url }), true, url);
		}
		for (const url of [PRODUCTION_URL, "https://orbitutor-staging.fly.dev", "http://localhost.evil.example", "http://127.0.0.2:3000", "http://0.0.0.0:3000", "ftp://localhost", "localhost:3000", "", undefined]) {
			assert.equal(isLoopbackOrigin(url), false, String(url));
			assert.throws(() => noLoginEnabled({ ...ON, BETTER_AUTH_URL: url }), /needs BETTER_AUTH_URL on a loopback origin/, String(url));
		}
	});

	it("fails the boot check and the auth instance on a public origin", () => {
		const production = { ...ON, BETTER_AUTH_URL: PRODUCTION_URL, NODE_ENV: "production", AUTH_PROVIDERS: "google", GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gs" };
		assert.throws(() => assertHostedAuthConfig(production), /loopback/);
		assert.throws(() => createHostedAuth({ env: { ...production, BETTER_AUTH_SECRET: "x".repeat(40), DATABASE_URL: "postgres://nobody@127.0.0.1:1/none" } }), /loopback/);
	});

	it("enables no provider and needs no Google credentials; AUTH_PROVIDERS is not read", () => {
		const staging = { ...ON, NODE_ENV: "production", AUTH_PROVIDERS: "google" };
		assert.doesNotThrow(() => assertHostedAuthConfig(staging));
		assert.deepEqual(enabledProviders(staging), []);
		assert.deepEqual(signInButtons(staging), []);
		assert.doesNotThrow(() => assertHostedAuthConfig({ ...ON, NODE_ENV: "production" }));
		// The test-only provider stays refused in production either way.
		assert.throws(() => assertHostedAuthConfig({ ...staging, AUTH_PROVIDERS: "mock-oidc" }), /mock-oidc.*ORBITUTOR_E2E/);
		// Off: exactly as before.
		assert.throws(() => assertHostedAuthConfig({ AUTH_PROVIDERS: "google", BETTER_AUTH_URL: BASE }), /GOOGLE_CLIENT_ID/);
		assert.throws(() => assertHostedAuthConfig({ BETTER_AUTH_URL: BASE }), /no sign-in provider/);
	});

	it("refuses a request whose Host is not BETTER_AUTH_URL's host", () => {
		assert.equal(noLoginHostRefusal(new Headers({ host: HOST }), ON), undefined);
		assert.equal(noLoginHostRefusal(new Headers({ host: "LOCALHOST:3997" }), ON), undefined);
		for (const host of ["evil.example", "localhost", "localhost:3000", "127.0.0.1:3997", "orbitutor-staging.flycast"]) {
			assert.equal(noLoginHostRefusal(new Headers({ host }), ON), NO_LOGIN_HOST_REFUSAL, host);
		}
		assert.equal(noLoginHostRefusal(new Headers(), ON), NO_LOGIN_HOST_REFUSAL);
		assert.equal(noLoginHostRefusal(new Headers({ host: "evil.example" }), {}), undefined, "off: no check");
	});
});

describe("no-login requests (hosted, Postgres)", () => {
	let db: TestDb;
	let memory: ReturnType<typeof createInMemoryUserDataLoader>;
	let saved: Record<string, string | undefined>;
	const vars = {
		...ON,
		AUTH_PROVIDERS: "google",
		GOOGLE_CLIENT_ID: undefined,
		GOOGLE_CLIENT_SECRET: undefined,
		BETTER_AUTH_SECRET: "test-better-auth-secret-0123456789abcdef0123456789",
	};

	before(async () => {
		db = await startTestDb();
		saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
		for (const [k, v] of Object.entries(vars)) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
		setAuthForTesting(createHostedAuth({ env: process.env, pool: db.appPool }));
		configureOwnershipForTests({ db: () => db.appPool, recover: async () => {} });
		memory = createInMemoryUserDataLoader((userId) => inMemoryStores(desktopStores, userId));
		configureUserDataLoader(memory.loader);
	});

	after(async () => {
		setAuthForTesting(undefined);
		for (const userId of [...leaseTable().held.keys()]) unregisterUserData(userId);
		configureUserDataLoader(undefined);
		configureOwnershipForTests({});
		memory.cleanup();
		for (const [k, v] of Object.entries(saved)) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
		await db.stop();
	});

	const staging = async () => (await db.ownerPool.query<{ id: string; name: string; emailVerified: boolean }>(`SELECT id, name, "emailVerified" FROM "user" WHERE email = $1`, [NO_LOGIN_USER.email])).rows;

	it("creates the staging user once, even under concurrent first requests", async () => {
		const sessions = await Promise.all(Array.from({ length: 6 }, () => getSession(new Headers({ host: HOST }))));
		const rows = await staging();
		assert.equal(rows.length, 1);
		assert.equal(rows[0]!.name, NO_LOGIN_USER.name);
		assert.equal(rows[0]!.emailVerified, true);
		for (const session of sessions) {
			assert.equal(session?.userId, rows[0]!.id);
			assert.equal(session?.sessionId, NO_LOGIN_SESSION_ID);
			assert.equal(session?.user.email, NO_LOGIN_USER.email);
			assert.deepEqual(session?.setCookies, []);
		}
		assert.equal(await getSession(new Headers({ host: "evil.example" })), null, "another Host is no session");
	});

	it("runs API handlers as the staging user without a cookie, through the lease", async () => {
		const [row] = await staging();
		const handler = withUser((_request: Request, _context: unknown) => Response.json({ userId: requireUser().userId }));
		const res = await handler(new Request(`${BASE}/api/chats`, { headers: { host: HOST } }), undefined);
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { userId: row!.id });
		assert.ok(leaseTable().held.has(row!.id), "this machine holds the staging user's lease");
		// Mutations still need the app's Origin (CSRF).
		const csrf = await handler(new Request(`${BASE}/api/chats`, { method: "POST", headers: { host: HOST, origin: "https://evil.example" } }), undefined);
		assert.equal(csrf.status, 403);
		const posted = await handler(new Request(`${BASE}/api/chats`, { method: "POST", headers: { host: HOST, origin: BASE } }), undefined);
		assert.equal(posted.status, 200);
		const wrongHost = await handler(new Request(`${BASE}/api/chats`, { headers: { host: "evil.example" } }), undefined);
		assert.equal(wrongHost.status, 401);
	});

	it("proxy: no cookie needed, no sign-in redirect; another Host is 403", async () => {
		const api = await proxy(new NextRequest(`${BASE}/api/chats`, { headers: { host: HOST } }));
		assert.equal(api.headers.get("x-middleware-next"), "1");
		const page = await proxy(new NextRequest(`${BASE}/chat/new`, { headers: { host: HOST } }));
		assert.equal(page.status, 200);
		assert.equal(page.headers.get("location"), null);
		assert.equal(page.headers.get("x-middleware-next"), "1");
		const apiElsewhere = await proxy(new NextRequest(`${BASE}/api/chats`, { headers: { host: "evil.example" } }));
		assert.equal(apiElsewhere.status, 403);
		const pageElsewhere = await proxy(new NextRequest(`${BASE}/chat/new`, { headers: { host: "evil.example" } }));
		assert.equal(pageElsewhere.status, 403);
		const health = await proxy(new NextRequest(`${BASE}/api/healthz`, { headers: { host: "10.0.0.5:3000" } }));
		assert.equal(health.headers.get("x-middleware-next"), "1", "the health check answers on any host");
	});

	it("after the user row is deleted, the next request creates a new staging user", async () => {
		const [before] = await staging();
		for (const userId of [...leaseTable().held.keys()]) unregisterUserData(userId);
		configureOwnershipForTests({ db: () => db.appPool, recover: async () => {} });
		await db.ownerPool.query(`DELETE FROM "user" WHERE id = $1`, [before!.id]);
		const session = await getSession(new Headers({ host: HOST }));
		const rows = await staging();
		assert.equal(rows.length, 1);
		assert.notEqual(rows[0]!.id, before!.id, "a new id: the old prefix's purge cannot touch it");
		assert.equal(session?.userId, rows[0]!.id);
	});
});
