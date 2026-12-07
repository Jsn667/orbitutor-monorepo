/**
 * TEST-ONLY signed-in sessions for hosted route tests: Better Auth on a
 * throwaway Postgres (tests/helpers/hosted-pg.ts) and a mock OIDC provider
 * (e2e/stack/mock-oidc.ts, oauth2-mock-server), driven through Better Auth's
 * own handler, so a test gets a real session cookie that `withUser` accepts.
 *
 *   const sessions = await startHostedSessions(db);
 *   const alice = await sessions.signIn(USER_A);   // { userId, browser, request() }
 *   await route(alice.request("/api/chats", { method: "POST", json: {...} }));
 *   await sessions.stop();
 *
 * `startHostedSessions` sets the hosted auth env and installs the auth
 * instance (setAuthForTesting); `stop` restores both.
 */
import { startMockOidc, USER_A, type MockOidc, type MockUser } from "../../e2e/stack/mock-oidc.ts";
import { createHostedAuth, getSession, setAuthForTesting, type HostedAuth } from "../../src/server/hosted/auth.ts";
import { SESSION_COOKIE_NAME } from "../../src/server/hosted/request-guards.ts";
import type { TestDb } from "./hosted-pg.ts";

export const SESSION_BASE = "http://127.0.0.1:3999";

/** A tiny cookie jar over Better Auth's handler (no network to the app). */
export class AuthBrowser {
	cookies = new Map<string, string>();
	setCookies: string[] = [];
	constructor(readonly auth: HostedAuth, readonly ip = "198.51.100.7", readonly base = SESSION_BASE) {}
	header() {
		return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
	}
	async request(path: string, init: { method?: string; json?: unknown; origin?: string | null; headers?: Record<string, string> } = {}) {
		const headers: Record<string, string> = { "fly-client-ip": this.ip, ...init.headers };
		const cookie = this.header();
		if (cookie) headers.cookie = cookie;
		const method = init.method ?? (init.json === undefined ? "GET" : "POST");
		if (init.origin !== null && method !== "GET") headers.origin = init.origin ?? this.base;
		if (init.json !== undefined) headers["content-type"] = "application/json";
		const res = await this.auth.handler(new Request(path.startsWith("http") ? path : `${this.base}${path}`, { method, headers, body: init.json === undefined ? undefined : JSON.stringify(init.json) }));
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

/** Sign `browser` in through the mock IdP. Returns the authorize URL, the
 * callback URL, the callback response and the cookies it set. */
export async function signInWithMockOidc(browser: AuthBrowser, oidc: MockOidc, user: MockUser = USER_A) {
	const start = await browser.request("/api/auth/sign-in/social", { json: { provider: "mock-oidc", callbackURL: "/chat/new" } });
	if (start.status !== 200) throw new Error(`sign-in did not start: ${start.status} ${await start.clone().text()}`);
	const { url } = (await start.json()) as { url: string };
	oidc.nextUser(user);
	const authorize = await fetch(url, { redirect: "manual" });
	await authorize.arrayBuffer();
	const callback = authorize.headers.get("location")!;
	const before = browser.setCookies.length;
	const res = await browser.request(callback);
	return { authorizeUrl: new URL(url), callback: new URL(callback), res, setCookies: browser.setCookies.slice(before) };
}

/** Env for Better Auth with the mock IdP (ORBITUTOR_E2E, never production). */
export function hostedAuthEnv(issuer: string, base = SESSION_BASE): Record<string, string> {
	return {
		ORBITUTOR_HOSTED: "1",
		ORBITUTOR_E2E: "1",
		NODE_ENV: "test",
		BETTER_AUTH_URL: base,
		BETTER_AUTH_SECRET: "test-better-auth-secret-0123456789abcdef0123456789",
		AUTH_PROVIDERS: "mock-oidc",
		MOCK_OIDC_ISSUER: issuer,
		MOCK_OIDC_CLIENT_ID: "orbitutor-e2e",
		MOCK_OIDC_CLIENT_SECRET: "orbitutor-e2e-secret",
	};
}

export interface SignedInUser {
	userId: string;
	browser: AuthBrowser;
	/** A request to the app as this user: session cookie, and the app's
	 * Origin on mutations (withUser's CSRF check). */
	request(path: string, init?: { method?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string> }): Request;
}

export interface HostedSessions {
	auth: HostedAuth;
	oidc: MockOidc;
	base: string;
	signIn(user?: MockUser): Promise<SignedInUser>;
	stop(): Promise<void>;
}

export async function startHostedSessions(db: TestDb, options: { base?: string } = {}): Promise<HostedSessions> {
	const base = options.base ?? SESSION_BASE;
	const oidc = await startMockOidc();
	const env = hostedAuthEnv(oidc.issuer, base);
	const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
	Object.assign(process.env, env);
	const auth = createHostedAuth({ env, pool: db.appPool });
	setAuthForTesting(auth);
	let ip = 10;
	return {
		auth,
		oidc,
		base,
		async signIn(user = USER_A) {
			const browser = new AuthBrowser(auth, `198.51.100.${ip++}`, base);
			await signInWithMockOidc(browser, oidc, user);
			const session = await getSession(new Headers({ cookie: browser.header() }), auth);
			if (!session) throw new Error("sign-in produced no session");
			return {
				userId: session.userId,
				browser,
				request(path, init = {}) {
					const method = init.method ?? (init.json === undefined && init.body === undefined ? "GET" : "POST");
					const headers: Record<string, string> = { cookie: browser.header(), ...init.headers };
					if (method !== "GET" && method !== "HEAD") headers.origin ??= new URL(base).origin;
					if (init.json !== undefined) headers["content-type"] ??= "application/json";
					return new Request(path.startsWith("http") ? path : `${base}${path}`, { method, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
				},
			};
		},
		async stop() {
			setAuthForTesting(undefined);
			for (const [k, v] of Object.entries(saved)) {
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
			}
			await oidc.stop();
		},
	};
}
