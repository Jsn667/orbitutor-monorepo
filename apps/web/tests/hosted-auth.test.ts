/**
 * WS1 hosted authentication: provider registry, callbackURL validation,
 * withUser (desktop pass-through, hosted 401/403), the hosted proxy, and the
 * full OAuth sign-in against a mock OIDC provider (oauth2-mock-server) with
 * Better Auth on a throwaway Postgres: session rotation, immediate
 * revocation, expiry, rate limit by fly-client-ip.
 */
import "./helpers/hosted-hooks.ts"; // first: the web app's hooks (server/hooks.ts)
import "./helpers/next-async-storage.ts";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch as unstable_doesProxyMatch } from "next/experimental/testing/server";
import { startMockOidc, USER_A, USER_B, type MockOidc } from "./helpers/e2e-stack.ts";
import { config, proxy } from "../proxy.ts";
import { assertHostedAuthConfig, betterAuthProviderOptions, enabledProviders, PROVIDER_REGISTRY, signInButtons } from "../server/auth-providers.ts";
import { createHostedAuth, getSession, setAuthForTesting, type HostedAuth } from "../server/auth.ts";
import { isSafeCallbackPath, unsafeCallbackField } from "../server/callback-url.ts";
import { hasSessionCookie, hostedCsrfRefusal, SESSION_COOKIE_NAME } from "../server/request-guards.ts";
import { requireUser } from "../server/user-context.ts";
import { configureUserDataLoader, unregisterUserData } from "../server/user-data.ts";
import { configureOwnershipForTests } from "../server/ownership.ts";
import { withUser } from "../server/with-user.ts";
import { startTestDb, type TestDb } from "./helpers/hosted-pg.ts";
import { AuthBrowser, signInWithMockOidc } from "./helpers/hosted-session.ts";
import { createInMemoryUserDataLoader } from "./helpers/in-memory-user-data.ts";
import { desktopStores } from "../server/active-stores.ts";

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
	it("without a session: 401 JSON, handler never runs", async () => {
		await withEnv({ BETTER_AUTH_URL: BASE }, async () => {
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

	it("API without a session cookie is 401, pages go to /sign-in, auth routes are public", async () => {
		await withEnv({ BETTER_AUTH_URL: BASE }, async () => {
			const api = await proxy(new NextRequest(`${BASE}/api/chats`));
			assert.equal(api.status, 401);
			const page = await proxy(new NextRequest(`${BASE}/chat/new`));
			assert.equal(page.status, 307);
			assert.equal(new URL(page.headers.get("location")!).pathname, "/sign-in", "absolute (Next's adapter relativizes same-host targets)");
			assert.equal((await proxy(new NextRequest(`${BASE}/sign-in`))).headers.get("x-middleware-next"), "1");
			assert.equal((await proxy(new NextRequest(`${BASE}/api/auth/get-session`))).headers.get("x-middleware-next"), "1");
			const crossSite = await proxy(new NextRequest(`${BASE}/api/auth/sign-in/social`, { method: "POST", headers: { origin: "https://evil.example" } }));
			assert.equal(crossSite.status, 403);
			const optimistic = await proxy(new NextRequest(`${BASE}/api/chats`, { headers: { cookie: `${SESSION_COOKIE_NAME}=t.s` } }));
			assert.equal(optimistic.headers.get("x-middleware-next"), "1", "the session itself is checked by withUser");
		});
	});
});

