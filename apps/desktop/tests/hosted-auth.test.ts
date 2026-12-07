/**
 * WS1 hosted authentication: provider registry, callbackURL validation,
 * withUser (desktop pass-through, hosted 401/403), the hosted proxy, and the
 * full OAuth sign-in against a mock OIDC provider (oauth2-mock-server) with
 * Better Auth on a throwaway Postgres: session rotation, immediate
 * revocation, expiry, rate limit by fly-client-ip.
 */
import "./helpers/next-async-storage.ts";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch as unstable_doesProxyMatch } from "next/experimental/testing/server";
import { startMockOidc, USER_A, USER_B, type MockOidc } from "../e2e/stack/mock-oidc.ts";
import { config, proxy } from "../proxy.ts";
import { assertHostedAuthConfig, betterAuthProviderOptions, enabledProviders, PROVIDER_REGISTRY, signInButtons } from "../src/server/hosted/auth-providers.ts";
import { createHostedAuth, getSession, setAuthForTesting, type HostedAuth } from "../src/server/hosted/auth.ts";
import { isSafeCallbackPath, unsafeCallbackField } from "../src/server/hosted/callback-url.ts";
import { hasSessionCookie, hostedCsrfRefusal, SESSION_COOKIE_NAME } from "../src/server/hosted/request-guards.ts";
import { requireUser } from "../src/server/hosted/user-context.ts";
import { configureUserDataLoader, unregisterUserData } from "../src/server/hosted/user-data.ts";
import { configureOwnershipForTests } from "../src/server/hosted/ownership.ts";
import { withUser } from "../src/server/hosted/with-user.ts";
import { startTestDb, type TestDb } from "./helpers/hosted-pg.ts";
import { createInMemoryUserDataLoader } from "./helpers/in-memory-user-data.ts";
import { desktopStores } from "../src/server/hosted/active-stores.ts";

const BASE = "http://127.0.0.1:3999";

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
	const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
	const restore = () => {
		for (const [k, v] of Object.entries(saved)) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
	};
	for (const [k, v] of Object.entries(vars)) {
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
	let result: T;
	try {
		result = fn();
	} catch (error) {
		restore();
		throw error;
	}
	if (result instanceof Promise) return result.finally(restore) as T;
	restore();
	return result;
}

const GOOGLE_ENV = { AUTH_PROVIDERS: "google", GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gsecret" };
const MOCK_ENV = { AUTH_PROVIDERS: "mock-oidc", MOCK_OIDC_CLIENT_ID: "orbitutor-e2e", MOCK_OIDC_CLIENT_SECRET: "s", MOCK_OIDC_ISSUER: "http://127.0.0.1:1/", ORBITUTOR_E2E: "1", NODE_ENV: "test" };

describe("provider registry", () => {
	it("enables only the providers AUTH_PROVIDERS lists, with their credentials", () => {
		const [google, ...rest] = enabledProviders(GOOGLE_ENV);
		assert.equal(rest.length, 0);
		assert.equal(google!.id, "google");
		assert.equal(google!.clientId, "gid");
		assert.deepEqual(signInButtons(GOOGLE_ENV), [{ id: "google", name: "Google" }]);
		assert.deepEqual(enabledProviders({}), []);
		assert.throws(() => assertHostedAuthConfig({}), /no sign-in provider/);
	});

	it("refuses unknown ids and missing credentials", () => {
		assert.throws(() => enabledProviders({ AUTH_PROVIDERS: "google,github", GOOGLE_CLIENT_ID: "a", GOOGLE_CLIENT_SECRET: "b" }), /unknown provider: github/);
		assert.throws(() => enabledProviders({ AUTH_PROVIDERS: "google", GOOGLE_CLIENT_ID: "a" }), /GOOGLE_CLIENT_SECRET/);
	});

	it("maps social kinds to socialProviders and oidc to genericOAuth discovery", () => {
		const google = betterAuthProviderOptions(enabledProviders(GOOGLE_ENV));
		assert.deepEqual(google.socialProviders.google, { clientId: "gid", clientSecret: "gsecret", scope: ["openid", "email", "profile"], disableDefaultScope: true });
		assert.equal(google.genericOAuth.length, 0);
		const mock = betterAuthProviderOptions(enabledProviders(MOCK_ENV));
		assert.equal(mock.genericOAuth[0]!.providerId, "mock-oidc");
		assert.equal(mock.genericOAuth[0]!.discoveryUrl, "http://127.0.0.1:1/.well-known/openid-configuration");
		assert.equal(mock.genericOAuth[0]!.pkce, true);
		// Better Auth names a social provider by its kind, so ids must match.
		for (const p of PROVIDER_REGISTRY) if (p.kind !== "oidc") assert.equal(p.id, p.kind);
	});

	it("refuses mock-oidc without ORBITUTOR_E2E=1 or in production", () => {
		assert.equal(enabledProviders(MOCK_ENV).length, 1);
		for (const env of [{ ...MOCK_ENV, ORBITUTOR_E2E: undefined }, { ...MOCK_ENV, NODE_ENV: "production" }, { ...MOCK_ENV, ORBITUTOR_E2E: "true" }]) {
			assert.throws(() => assertHostedAuthConfig(env), /mock-oidc.*ORBITUTOR_E2E/);
			assert.throws(() => enabledProviders(env), /mock-oidc.*ORBITUTOR_E2E/);
		}
		const prod = { ...MOCK_ENV, NODE_ENV: "production", BETTER_AUTH_URL: BASE, BETTER_AUTH_SECRET: "x".repeat(40), DATABASE_URL: "postgres://nobody@127.0.0.1:1/none" };
		assert.throws(() => createHostedAuth({ env: prod }), /mock-oidc.*ORBITUTOR_E2E/);
	});
});

describe("callbackURL", () => {
	it("accepts same-origin relative paths only", () => {
		for (const ok of ["/chat/new", "/", "/chat/abc?prompt=hi#x", "/settings"]) assert.equal(isSafeCallbackPath(ok), true, ok);
		for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "\\\\evil", "https://evil.example/chat/new", "/%2F%2Fevil.example", "/%5cevil", "javascript:alert(1)", "chat/new", "", "/a\nb", "/ /evil", 42, null]) {
			assert.equal(isSafeCallbackPath(bad), false, String(bad));
		}
		assert.equal(unsafeCallbackField({ callbackURL: "/chat/new", errorCallbackURL: "//evil" }), "errorCallbackURL");
		assert.equal(unsafeCallbackField({ provider: "google" }), undefined);
	});
});

describe("request guards", () => {
	const env = { BETTER_AUTH_URL: `${BASE}/` };
	it("CSRF: mutations need the app's Origin; reads pass", () => {
		const req = (method: string, headers: Record<string, string> = {}) => new Request(`${BASE}/api/chats`, { method, headers });
		assert.equal(hostedCsrfRefusal(req("GET"), env), undefined);
		assert.equal(hostedCsrfRefusal(req("POST", { origin: BASE }), env), undefined);
		assert.equal(hostedCsrfRefusal(req("POST", { origin: BASE, "sec-fetch-site": "same-origin" }), env), undefined);
		const refused: Record<string, string>[] = [{}, { origin: "null" }, { origin: "https://evil.example" }, { origin: "http://127.0.0.1:1" }, { origin: BASE, "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-origin" }];
		for (const headers of refused) {
			assert.ok(hostedCsrfRefusal(req("DELETE", headers), env), JSON.stringify(headers));
		}
		assert.ok(hostedCsrfRefusal(req("POST", { origin: BASE }), {}), "no BETTER_AUTH_URL fails closed");
	});

	it("finds the session cookie by its exact name", () => {
		assert.equal(SESSION_COOKIE_NAME, "__Secure-better-auth.session_token");
		assert.equal(hasSessionCookie(new Headers({ cookie: `a=1; ${SESSION_COOKIE_NAME}=tok.sig` })), true);
		assert.equal(hasSessionCookie(new Headers({ cookie: `${SESSION_COOKIE_NAME}=` })), false);
		assert.equal(hasSessionCookie(new Headers({ cookie: "better-auth.session_token=tok" })), false);
		assert.equal(hasSessionCookie(new Headers()), false);
	});
});

describe("withUser", () => {
	it("is a pass-through on the desktop: same arguments, same result", async () => {
		await withEnv({ ORBITUTOR_HOSTED: undefined }, async () => {
			const response = new Response("ok");
			const context = { params: Promise.resolve({ id: "x" }) };
			let seen: unknown[] = [];
			const wrapped = withUser((request: Request, ctx: typeof context) => {
				seen = [request, ctx];
				return response;
			});
			const request = new Request(`${BASE}/api/chats`, { method: "POST" });
			const result = wrapped(request, context);
			assert.equal(result, response, "the handler's own Response, synchronously");
			assert.deepEqual(seen, [request, context]);
			const failing = withUser((_request: Request, _context: unknown): Response => {
				throw new Error("boom");
			});
			assert.throws(() => failing(request, undefined), /boom/);
		});
	});

	it("hosted without a session: 401 JSON, handler never runs", async () => {
		await withEnv({ ORBITUTOR_HOSTED: "1", BETTER_AUTH_URL: BASE }, async () => {
			let ran = false;
			const wrapped = withUser((_request: Request, _context: unknown) => {
				ran = true;
				return new Response("secret");
			});
			const auth = { api: { getSession: async () => ({ response: null, headers: new Headers() }) } } as unknown as HostedAuth;
			setAuthForTesting(auth);
			try {
				const res = await wrapped(new Request(`${BASE}/api/chats`), undefined);
				assert.equal(res.status, 401);
				assert.deepEqual(await res.json(), { error: "Sign-in required." });
				const csrf = await wrapped(new Request(`${BASE}/api/chats`, { method: "POST", headers: { origin: "https://evil.example" } }), undefined);
				assert.equal(csrf.status, 403);
				// A failing session lookup never leaks its error text.
				setAuthForTesting({ api: { getSession: async () => { throw new Error("connection refused at 10.0.0.5"); } } } as unknown as HostedAuth);
				const down = await wrapped(new Request(`${BASE}/api/chats`), undefined);
				assert.equal(down.status, 503);
				assert.doesNotMatch(await down.text(), /10\.0\.0\.5|refused/);
				assert.equal(ran, false);
			} finally {
				setAuthForTesting(undefined);
			}
		});
	});
});

describe("proxy", () => {
	const matches = (path: string) => unstable_doesProxyMatch({ config, nextConfig: {}, url: `${BASE}${path}` });

	it("matches pages and /api, but not uploads, the streamed document route or assets", () => {
		for (const path of ["/", "/chat/new", "/sign-in", "/settings", "/api", "/api/chats", "/api/auth/get-session"]) assert.equal(matches(path), true, path);
		for (const path of ["/api/uploads/presign", "/api/uploads/finalize", "/api/plugins/x/documents/markdown", "/_next/static/chunk.js", "/fonts/a.woff2", "/favicon.ico", "/plugin-loader.js"]) {
			assert.equal(matches(path), false, path);
		}
	});

	it("hosted: API without a session cookie is 401, pages go to /sign-in, auth routes are public", async () => {
		await withEnv({ ORBITUTOR_HOSTED: "1", BETTER_AUTH_URL: BASE }, async () => {
			const api = await proxy(new NextRequest(`${BASE}/api/chats`));
			assert.equal(api.status, 401);
			const page = await proxy(new NextRequest(`${BASE}/chat/new`));
			assert.equal(page.status, 307);
			assert.equal(page.headers.get("location"), "/sign-in");
			assert.equal((await proxy(new NextRequest(`${BASE}/sign-in`))).headers.get("x-middleware-next"), "1");
			assert.equal((await proxy(new NextRequest(`${BASE}/api/auth/get-session`))).headers.get("x-middleware-next"), "1");
			const crossSite = await proxy(new NextRequest(`${BASE}/api/auth/sign-in/social`, { method: "POST", headers: { origin: "https://evil.example" } }));
			assert.equal(crossSite.status, 403);
			const optimistic = await proxy(new NextRequest(`${BASE}/api/chats`, { headers: { cookie: `${SESSION_COOKIE_NAME}=t.s` } }));
			assert.equal(optimistic.headers.get("x-middleware-next"), "1", "the session itself is checked by withUser");
		});
	});

	it("desktop: pages pass through untouched; /api keeps the desktop policy", async () => {
		await withEnv({ ORBITUTOR_HOSTED: undefined, LH_DESKTOP_SERVER: "1", LH_DESKTOP_API_SECRET: "s".repeat(64) }, async () => {
			assert.equal((await proxy(new NextRequest(`${BASE}/chat/new`))).headers.get("x-middleware-next"), "1");
			assert.equal((await proxy(new NextRequest(`${BASE}/api/chats`))).status, 403);
		});
	});
});

describe("sign-in through a mock OIDC provider (Better Auth + Postgres)", () => {
	let db: TestDb;
	let oidc: MockOidc;
	let auth: HostedAuth;
	let users: ReturnType<typeof createInMemoryUserDataLoader>;
	const env = () => ({
		ORBITUTOR_HOSTED: "1",
		ORBITUTOR_E2E: "1",
		NODE_ENV: "test",
		BETTER_AUTH_URL: BASE,
		BETTER_AUTH_SECRET: "test-better-auth-secret-0123456789abcdef0123456789",
		AUTH_PROVIDERS: "mock-oidc",
		MOCK_OIDC_ISSUER: oidc.issuer,
		MOCK_OIDC_CLIENT_ID: "orbitutor-e2e",
		MOCK_OIDC_CLIENT_SECRET: "orbitutor-e2e-secret",
	});
	let saved: Record<string, string | undefined>;

	before(async () => {
		db = await startTestDb();
		oidc = await startMockOidc();
		saved = Object.fromEntries(Object.keys(env()).map((k) => [k, process.env[k]]));
		Object.assign(process.env, env());
		auth = createHostedAuth({ env: env(), pool: db.appPool });
		setAuthForTesting(auth);
		users = createInMemoryUserDataLoader(() => desktopStores);
		configureUserDataLoader(users.loader);
		// WS3: real leases on the test database, no timers or recovery.
		configureOwnershipForTests({ db: () => db.appPool, recover: async () => {} });
	});

	after(async () => {
		setAuthForTesting(undefined);
		configureUserDataLoader(undefined);
		for (const id of users.users.keys()) unregisterUserData(id);
		users.cleanup();
		for (const [k, v] of Object.entries(saved)) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
		await oidc.stop();
		await db.stop();
	});

	/** A tiny cookie jar over Better Auth's handler (no network to the app). */
	class Browser {
		cookies = new Map<string, string>();
		setCookies: string[] = [];
		constructor(readonly ip = "198.51.100.7") {}
		header() {
			return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
		}
		async request(path: string, init: { method?: string; json?: unknown; origin?: string | null; headers?: Record<string, string> } = {}) {
			const headers: Record<string, string> = { "fly-client-ip": this.ip, ...init.headers };
			const cookie = this.header();
			if (cookie) headers.cookie = cookie;
			const method = init.method ?? (init.json === undefined ? "GET" : "POST");
			if (init.origin !== null && method !== "GET") headers.origin = init.origin ?? BASE;
			if (init.json !== undefined) headers["content-type"] = "application/json";
			const res = await auth.handler(new Request(path.startsWith("http") ? path : `${BASE}${path}`, { method, headers, body: init.json === undefined ? undefined : JSON.stringify(init.json) }));
			for (const raw of res.headers.getSetCookie()) {
				this.setCookies.push(raw);
				const [pair] = raw.split(";");
				const eq = pair!.indexOf("=");
				const name = pair!.slice(0, eq);
				const value = pair!.slice(eq + 1);
				if (value === "" || /max-age=0/i.test(raw)) this.cookies.delete(name);
				else this.cookies.set(name, value);
			}
			return res;
		}
		session() {
			return this.cookies.get(SESSION_COOKIE_NAME);
		}
	}

	async function signIn(browser: Browser, user = USER_A) {
		const start = await browser.request("/api/auth/sign-in/social", { json: { provider: "mock-oidc", callbackURL: "/chat/new" } });
		assert.equal(start.status, 200, await start.clone().text());
		const { url } = (await start.json()) as { url: string };
		oidc.nextUser(user);
		const authorize = await fetch(url, { redirect: "manual" });
		await authorize.arrayBuffer();
		const callback = authorize.headers.get("location")!;
		const before = browser.setCookies.length;
		const res = await browser.request(callback);
		return { authorizeUrl: new URL(url), callback: new URL(callback), res, setCookies: browser.setCookies.slice(before) };
	}

	const api = withUser(async (_request: Request, _context: unknown) => Response.json({ userId: requireUser().userId }));
	const call = (browser: Browser, method = "GET") =>
		api(new Request(`${BASE}/api/chats`, { method, headers: { cookie: browser.header(), ...(method === "GET" ? {} : { origin: BASE }) } }), undefined);

	it("signs in with state + S256 PKCE, lands on /chat/new with a secure session cookie, and withUser runs as that user", async () => {
		const browser = new Browser();
		const { authorizeUrl, callback, res, setCookies } = await signIn(browser);
		const q = authorizeUrl.searchParams;
		assert.equal(q.get("code_challenge_method"), "S256");
		assert.ok((q.get("state") ?? "").length >= 16);
		assert.equal(q.get("redirect_uri"), `${BASE}/api/auth/callback/mock-oidc`);
		assert.equal(callback.pathname, "/api/auth/callback/mock-oidc");
		assert.equal(res.status, 302);
		assert.equal(new URL(res.headers.get("location")!, BASE).href, `${BASE}/chat/new`);
		const session = setCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
		assert.ok(session, setCookies.join("\n"));
		assert.match(session!, /; HttpOnly/i);
		assert.match(session!, /; Secure/i);
		assert.match(session!, /; SameSite=Lax/i);
		assert.match(session!, /; Path=\//i);
		assert.doesNotMatch(session!, /; Domain=/i);
		for (const c of setCookies) {
			assert.match(c, /; Secure/i, c);
			assert.match(c, /; HttpOnly/i, c);
		}

		const who = await call(browser);
		assert.equal(who.status, 200);
		const { userId } = (await who.json()) as { userId: string };
		const row = await db.ownerPool.query(`SELECT email FROM "user" WHERE id = $1`, [userId]);
		assert.equal(row.rows[0]?.email, USER_A.email);
		assert.equal(users.loads.includes(userId), true, "ensureUserData loaded the user");
		const flushes = users.users.get(userId)!.flushes;
		assert.equal((await call(browser, "POST")).status, 200);
		assert.equal(users.users.get(userId)!.flushes, flushes + 1, "mutations await flush()");
	});

	it("rejects a tampered state and a replayed callback", async () => {
		const browser = new Browser();
		const start = await browser.request("/api/auth/sign-in/social", { json: { provider: "mock-oidc", callbackURL: "/chat/new" } });
		const { url } = (await start.json()) as { url: string };
		const authorize = await fetch(url, { redirect: "manual" });
		const callback = new URL(authorize.headers.get("location")!);
		const code = callback.searchParams.get("code")!;
		callback.searchParams.set("state", `${callback.searchParams.get("state")}x`);
		await (await browser.request(callback.href)).arrayBuffer();
		assert.equal(browser.session(), undefined);
		assert.equal(oidc.exchanges.some((e) => e.code === code), false);

		const victim = new Browser();
		const first = await signIn(victim);
		const replayer = new Browser();
		await (await replayer.request(first.callback.href)).arrayBuffer();
		assert.equal(replayer.session(), undefined);
	});

	it("rotates the session at sign-in: a planted value is replaced and the previous session ends", async () => {
		const browser = new Browser();
		browser.cookies.set(SESSION_COOKIE_NAME, "attacker-chosen");
		await signIn(browser);
		const first = browser.session()!;
		assert.notEqual(first, "attacker-chosen");
		const stolen = new Browser();
		stolen.cookies.set(SESSION_COOKIE_NAME, first);
		assert.equal((await call(stolen)).status, 200);
		await signIn(browser, USER_B);
		assert.notEqual(browser.session(), first);
		assert.equal((await call(stolen)).status, 401, "the previous session was revoked at sign-in");
		const who = (await (await call(browser)).json()) as { userId: string };
		const row = await db.ownerPool.query(`SELECT email FROM "user" WHERE id = $1`, [who.userId]);
		assert.equal(row.rows[0]?.email, USER_B.email);
	});

	it("revocation is immediate: sign-out and an expired row give 401 on the next request", async () => {
		const browser = new Browser();
		await signIn(browser);
		const stolen = new Browser();
		stolen.cookies.set(SESSION_COOKIE_NAME, browser.session()!);
		assert.equal((await call(stolen)).status, 200);
		const out = await browser.request("/api/auth/sign-out", { json: {} });
		assert.ok(out.status < 400, String(out.status));
		assert.equal((await call(stolen)).status, 401);

		const other = new Browser();
		await signIn(other);
		const token = decodeURIComponent(other.session()!).split(".")[0]!;
		assert.equal((await call(other)).status, 200);
		await db.ownerPool.query(`UPDATE "session" SET "expiresAt" = now() - interval '1 minute' WHERE "token" = $1`, [token]);
		assert.equal((await call(other)).status, 401);
		assert.equal(await getSession(new Headers({ cookie: other.header() })), null);

		const forged = new Browser();
		forged.cookies.set(SESSION_COOKIE_NAME, `${token}.forgedsignature`);
		assert.equal((await call(forged)).status, 401);
	});

	it("refuses absolute and scheme-relative callback URLs", async () => {
		for (const target of ["https://evil.example", "//evil.example", "/\\evil.example", "https://evil.example/chat/new", "/%2F%2Fevil.example", "javascript:alert(1)", `${BASE}/chat/new`]) {
			const res = await new Browser(`203.0.113.${Math.floor(Math.random() * 200)}`).request("/api/auth/sign-in/social", { json: { provider: "mock-oidc", callbackURL: target } });
			assert.ok(res.status >= 400 && res.status < 500, `${target} → ${res.status}`);
		}
	});

	it("rate-limits sign-in per fly-client-ip; X-Forwarded-For is ignored", async () => {
		const browser = new Browser("192.0.2.99");
		const statuses: number[] = [];
		for (let i = 0; i < 30 && !statuses.includes(429); i++) {
			statuses.push((await browser.request("/api/auth/sign-in/social", { json: { provider: "mock-oidc", callbackURL: "/chat/new" } })).status);
		}
		assert.ok(statuses.includes(429), statuses.join(","));
		const spoofed = await browser.request("/api/auth/sign-in/social", { json: { provider: "mock-oidc", callbackURL: "/chat/new" }, headers: { "x-forwarded-for": "203.0.113.77" } });
		assert.equal(spoofed.status, 429);
		const elsewhere = await new Browser("192.0.2.100").request("/api/auth/sign-in/social", { json: { provider: "mock-oidc", callbackURL: "/chat/new" } });
		assert.equal(elsewhere.status, 200);
		const rows = await db.ownerPool.query(`SELECT count(*)::int AS n FROM "rateLimit"`);
		assert.ok(rows.rows[0]!.n > 0, "rate limits are stored in Postgres");
	});
});
