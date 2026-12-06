/**
 * Auth security (WS13 brief): OAuth state + PKCE, callback tampering and
 * replay, cookie flags, session fixation, CSRF, open redirects, server-side
 * sign-out, sign-in rate limit, session expiry, and 401 on every API route
 * without a session.
 */
import fs from "node:fs";
import path from "node:path";
import { AUTH, AUTH_TABLES, hostedEnv, MOCK_PROVIDER_ID, PAGES, SESSION_COOKIE, SIGN_IN_BUTTON } from "../contracts.ts";
import { expect, test, USER_A, USER_B } from "../fixtures.ts";
import { caseFor } from "../isolation/route-cases.ts";
import { ApiClient, authorizeAt, beginSignIn, signIn } from "../lib/http-client.ts";
import { pendingReason, waitsOn, withStack } from "../lib/product-gates.ts";
import { fillPattern, routeInventory, APP_ROOT } from "../lib/route-inventory.ts";
import { createAppInstance } from "../stack/app-instance.ts";
import { freePort } from "../stack/ports.ts";

const SAMPLE = { id: "x0", threadId: "t0", snapshotId: "s0", section: "appearance", segment: ["teacher"], file: ["index.js"], all: ["x"] };
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const inventory = routeInventory();
/** Every route + method that needs a session (not exempt). */
const protectedCalls = inventory.flatMap((r) => r.methods.filter((m) => caseFor(r.pattern, m)?.kind !== "exempt").map((m) => ({ method: m, pattern: r.pattern, url: fillPattern(r.pattern, SAMPLE) })));

test.describe("OAuth flow", () => {
	waitsOn(test, "WS1");

	test("the authorize URL carries state, S256 PKCE, our client and the callback", async ({ stack, anon }) => {
		const { status, authorizeUrl } = await beginSignIn(anon);
		expect(status).toBe(200);
		const q = authorizeUrl!.searchParams;
		expect(authorizeUrl!.origin).toBe(new URL(stack.oidc.issuer).origin);
		expect(q.get("response_type")).toBe("code");
		expect(q.get("state")?.length ?? 0).toBeGreaterThanOrEqual(16);
		expect(q.get("code_challenge_method")).toBe("S256");
		expect(q.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(q.get("redirect_uri")).toBe(`${stack.url}${AUTH.callback}`);
		// Two starts never share state or challenge.
		const again = (await beginSignIn(new ApiClient(stack.url))).authorizeUrl!.searchParams;
		expect(again.get("state")).not.toBe(q.get("state"));
		expect(again.get("code_challenge")).not.toBe(q.get("code_challenge"));
	});

	test("a tampered state is rejected before the code is exchanged", async ({ stack, anon }) => {
		const { authorizeUrl } = await beginSignIn(anon);
		const callback = await authorizeAt(stack.oidc, authorizeUrl!, USER_A);
		const code = callback.searchParams.get("code")!;
		callback.searchParams.set("state", `${callback.searchParams.get("state")}x`);
		const res = await anon.request(callback.toString());
		await res.arrayBuffer();
		expect(anon.session()).toBeUndefined();
		expect(res.headers.get("location") ?? "").not.toContain(PAGES.chatNew);
		expect(stack.oidc.exchanges.some((e) => e.code === code)).toBe(false);
	});

	test("a callback without the state cookie (another browser) is rejected", async ({ stack, anon }) => {
		const { authorizeUrl } = await beginSignIn(anon);
		const callback = await authorizeAt(stack.oidc, authorizeUrl!, USER_A);
		const stranger = new ApiClient(stack.url);
		await (await stranger.request(callback.toString())).arrayBuffer();
		expect(stranger.session()).toBeUndefined();
	});

	test("a replayed callback (same code and state) gives no second session", async ({ stack }) => {
		const { client, trace } = await signIn(stack.url, stack.oidc, USER_A);
		const first = client.session();
		for (const replayer of [new ApiClient(stack.url), client]) {
			const before = replayer.jar.history.length;
			const res = await replayer.request(trace.callbackUrl.toString());
			await res.arrayBuffer();
			const issued = replayer.jar.history.slice(before).filter((c) => c.name === SESSION_COOKIE && c.value);
			expect(issued, "no session cookie issued on replay").toEqual([]);
		}
		expect(client.session()).toBe(first);
	});

	test("session cookie: __Secure- prefix, HttpOnly, Secure, SameSite=Lax, Path=/", async ({ stack }) => {
		const { trace } = await signIn(stack.url, stack.oidc, USER_A);
		const session = trace.setCookies.find((c) => c.name === SESSION_COOKIE && c.value);
		expect(session, `Set-Cookie for ${SESSION_COOKIE}`).toBeTruthy();
		expect(session!.name.startsWith("__Secure-")).toBe(true);
		expect(session!.attributes.httponly).toBe(true);
		expect(session!.attributes.secure).toBe(true);
		expect(String(session!.attributes.samesite).toLowerCase()).toBe("lax");
		expect(session!.attributes.path).toBe("/");
		expect(session!.attributes.domain, "host-only cookie").toBeUndefined();
		// Every cookie the auth flow sets is Secure and HttpOnly.
		for (const c of trace.setCookies) {
			expect(c.attributes.secure, c.name).toBe(true);
			expect(c.attributes.httponly, c.name).toBe(true);
		}
	});

	test("session fixation: a planted session value is replaced at sign-in", async ({ stack }) => {
		const victim = new ApiClient(stack.url);
		victim.jar.cookies.set(SESSION_COOKIE, "attacker-chosen-session-id");
		await signIn(stack.url, stack.oidc, USER_A, { client: victim });
		expect(victim.session()).not.toBe("attacker-chosen-session-id");
	});

	test("session id rotates across sign-ins, also when switching user on one browser", async ({ stack }) => {
		const { client } = await signIn(stack.url, stack.oidc, USER_A);
		const first = client.session();
		await signIn(stack.url, stack.oidc, USER_A, { client });
		const second = client.session();
		expect(second).not.toBe(first);
		await signIn(stack.url, stack.oidc, USER_B, { client });
		expect(client.session()).not.toBe(second);
		const who = await client.json<{ user?: { email?: string } }>(AUTH.getSession);
		expect(who.body.user?.email).toBe(USER_B.email);
	});

	for (const target of ["https://evil.example", "//evil.example", "/\\evil.example", "https://evil.example/chat/new", "/%2F%2Fevil.example", "javascript:alert(1)"]) {
		test(`open redirect refused: callbackURL=${target}`, async ({ stack }) => {
			const client = new ApiClient(stack.url);
			const start = await beginSignIn(client, target);
			if (!start.authorizeUrl) {
				expect(start.status).toBeGreaterThanOrEqual(400);
				expect(start.status).toBeLessThan(500);
				return;
			}
			const callback = await authorizeAt(stack.oidc, start.authorizeUrl, USER_A);
			const res = await client.request(callback.toString());
			await res.arrayBuffer();
			const location = res.headers.get("location");
			if (location) expect(new URL(location, stack.url).origin).toBe(new URL(stack.url).origin);
		});
	}
});

test.describe("sessions", () => {
	waitsOn(test, "WS1");

	test("sign-out invalidates the session server-side: the old cookie gets 401", async ({ stack }) => {
		const { client } = await signIn(stack.url, stack.oidc, USER_A);
		const stolen = client.fork();
		expect((await stolen.request("/api/chats")).status).toBe(200);
		const out = await client.request(AUTH.signOut, { method: "POST", json: {} });
		expect(out.status).toBeLessThan(400);
		expect((await stolen.request("/api/chats")).status).toBe(401);
		expect((await client.request("/api/chats")).status).toBe(401);
	});

	test("an expired session: API 401 and pages redirect to /sign-in", async ({ stack, page, context }) => {
		const { client } = await signIn(stack.url, stack.oidc, USER_A);
		// The cookie is `<token>.<signature>`, URL-encoded; the table keeps the token.
		const token = decodeURIComponent(client.session()!).split(".")[0]!;
		await stack.pg.sql(`UPDATE ${AUTH_TABLES.session} SET ${AUTH_TABLES.sessionExpires} = now() - interval '1 minute' WHERE ${AUTH_TABLES.sessionToken} = '${token.replace(/'/g, "''")}'`, "orbitutor");
		expect((await client.request("/api/chats")).status).toBe(401);
		await context.addCookies([...client.jar.cookies].map(([name, value]) => ({ name, value, url: stack.url, secure: true, httpOnly: true, sameSite: "Lax" as const })));
		await page.goto(PAGES.chatNew);
		await expect(page).toHaveURL(new RegExp(`${PAGES.signIn}(\\?|$)`));
	});

	test("unauthenticated pages redirect to /sign-in", async ({ page }) => {
		await page.goto(PAGES.chatNew);
		await expect(page).toHaveURL(new RegExp(`${PAGES.signIn}(\\?|$)`));
	});

	test("the sign-in page signs in through the mock IdP and lands on /chat/new", async ({ page }) => {
		await page.goto(PAGES.signIn);
		await page.locator(SIGN_IN_BUTTON).click();
		await expect(page).toHaveURL(new RegExp(`${PAGES.chatNew}$`));
		const cookies = await page.context().cookies();
		expect(cookies.find((c) => c.name === SESSION_COOKIE)).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax" });
	});
});

test.describe("CSRF on mutating /api", () => {
	waitsOn(test, "WS1");
	const mutations = protectedCalls.filter((c) => MUTATING.has(c.method));

	test("cross-origin and missing-Origin mutations are 403 on every route", async ({ stack }) => {
		const { client } = await signIn(stack.url, stack.oidc, USER_A);
		const failures: string[] = [];
		for (const call of mutations) {
			const variants: Array<[string, { origin?: string | null; headers?: Record<string, string> }]> = [
				["Origin: evil", { origin: "https://evil.example" }],
				["Origin: null", { origin: "null" }],
				["no Origin", { origin: null }],
				["no Origin, Sec-Fetch-Site: cross-site", { origin: null, headers: { "sec-fetch-site": "cross-site" } }],
				["Origin: sibling port", { origin: new URL(stack.url).origin.replace(/:\d+$/, ":1") }],
			];
			for (const [label, opts] of variants) {
				const res = await client.request(call.url, { method: call.method, json: {}, ...opts });
				await res.arrayBuffer();
				if (res.status !== 403) failures.push(`${call.method} ${call.pattern} [${label}] → ${res.status}`);
			}
		}
		expect(failures).toEqual([]);
	});

	test("a same-origin mutation passes the CSRF check", async ({ stack }) => {
		const { client } = await signIn(stack.url, stack.oidc, USER_A);
		const res = await client.json("/api/chats", { method: "POST", json: { title: "csrf control" } });
		expect(res.status).toBe(200);
	});

	test("Better Auth refuses a sign-in started from another origin", async ({ anon }) => {
		const res = await anon.request(AUTH.signIn, { method: "POST", json: { providerId: MOCK_PROVIDER_ID, callbackURL: PAGES.chatNew }, origin: "https://evil.example" });
		expect(res.status).toBe(403);
	});
});

test.describe("no session, no API", () => {
	waitsOn(test, "WS1");

	test("every protected API route and method is 401 without a session", async ({ anon }) => {
		const failures: string[] = [];
		for (const call of protectedCalls) {
			const res = await anon.request(call.url, { method: call.method, ...(MUTATING.has(call.method) ? { json: {} } : {}) });
			await res.arrayBuffer();
			if (res.status !== 401) failures.push(`${call.method} ${call.pattern} → ${res.status}`);
		}
		expect(failures).toEqual([]);
	});

	test("a forged or truncated session cookie is 401", async ({ stack }) => {
		const { client } = await signIn(stack.url, stack.oidc, USER_A);
		const real = client.session()!;
		for (const forged of ["forged", `${real}x`, real.slice(0, -2), real.split(".")[0]!]) {
			const c = new ApiClient(stack.url);
			c.jar.cookies.set(SESSION_COOKIE, forged);
			expect((await c.request("/api/chats")).status, forged.slice(0, 12)).toBe(401);
		}
	});
});

test.describe("sign-in rate limit", () => {
	waitsOn(test, "WS1");
	test.describe.configure({ mode: "serial" });

	test("hammering sign-in gets 429, and a spoofed X-Forwarded-For does not reset it", async ({ anon }) => {
		const statuses: number[] = [];
		for (let i = 0; i < 30 && !statuses.includes(429); i++) statuses.push((await beginSignIn(anon)).status);
		expect(statuses).toContain(429);
		const spoofed = await anon.request(AUTH.signIn, { method: "POST", json: { providerId: MOCK_PROVIDER_ID, callbackURL: PAGES.chatNew }, headers: { "x-forwarded-for": "203.0.113.77" } });
		expect(spoofed.status).toBe(429);
	});

	test("the limit window passes (later suites can sign in again)", async ({ anon }) => {
		test.setTimeout(120_000);
		await expect.poll(async () => (await beginSignIn(anon)).status, { timeout: 90_000, intervals: [2_000] }).toBe(200);
	});
});

test.describe("mock-oidc in a production build", () => {
	const reason = pendingReason(withStack());
	const built = fs.existsSync(path.join(APP_ROOT, ".next", "BUILD_ID"));
	test.fixme(reason !== undefined, reason ?? "");
	test.skip(reason === undefined && !built, "needs a production build: run `npm run build -w orbitutor` first");

	test("next start with ORBITUTOR_E2E=1 refuses to boot or offers no mock-oidc provider", async ({ stack }) => {
		test.setTimeout(240_000);
		const port = await freePort();
		const home = path.join(stack.root, "prod-check");
		const env = hostedEnv({ machineId: "e2e-prod-check", databaseUrl: stack.databaseUrl, migrationUrl: stack.migrationUrl, publicUrl: `http://127.0.0.1:${port}`, issuer: stack.oidc.issuer, scratchDir: path.join(home, "scratch"), dataDir: path.join(home, "data"), modelBaseUrl: stack.model.baseUrl });
		const prod = createAppInstance({ id: "e2e-prod-check", port, home, env, mode: "start", bootTimeoutMs: 60_000 });
		try {
			await prod.start();
		} catch {
			expect(prod.log()).toMatch(/mock-oidc|ORBITUTOR_E2E/i);
			return;
		}
		try {
			const res = await new ApiClient(prod.url).request(AUTH.signIn, { method: "POST", json: { providerId: MOCK_PROVIDER_ID, callbackURL: PAGES.chatNew } });
			expect(res.status).toBeGreaterThanOrEqual(400);
		} finally {
			await prod.kill();
		}
	});
});
