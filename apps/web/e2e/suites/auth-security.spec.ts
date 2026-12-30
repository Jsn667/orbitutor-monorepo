/**
 * Auth security (WS13 brief): OAuth state + PKCE, callback tampering and
 * replay, cookie flags, session fixation, CSRF, open redirects, server-side
 * sign-out, sign-in rate limit, session expiry, and 401 on every API route
 * without a session.
 */
import path from "node:path";
import { AUTH, AUTH_TABLES, FLY, hostedEnv, MOCK_PROVIDER_ID, PAGES, PG_ROLES, SESSION_COOKIE } from "../contracts.ts";
import { expect, test, USER_A, USER_B } from "../fixtures.ts";
import { caseFor } from "../isolation/route-cases.ts";
import { browserSignIn, CHAT_NEW_URL, pageFetch, sessionCookie, SIGN_IN_URL } from "../lib/browser.ts";
import { ApiClient, authorizeAt, beginSignIn, signIn, signInLimitExhausted, signInSlot } from "../lib/http-client.ts";
import { pendingReason, waitsOn, withStack } from "../lib/product-gates.ts";
import { fillPattern, routeInventory } from "../lib/route-inventory.ts";
import { createAppInstance, runBuild } from "../stack/app-instance.ts";
import { freePort } from "../stack/ports.ts";

const SAMPLE = { id: "x0", family: "x0", sha256: "a".repeat(64), threadId: "t0", snapshotId: "s0", section: "appearance", segment: ["teacher"], file: ["index.js"], all: ["x"], key: ["u", "x", "uploads", "u_0", "x.pdf"] };
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const inventory = routeInventory();
/** Every route + method that needs a session (not exempt). `hostedOff`:
 * refused by capability gating (WS7), which runs before the session check,
 * so it answers 404 to everyone (decided: it leaks nothing user-specific). */
const protectedCalls = inventory.flatMap((r) =>
	r.methods
		.filter((m) => caseFor(r.pattern, m)?.kind !== "exempt")
		.map((m) => ({ method: m, pattern: r.pattern, url: fillPattern(r.pattern, SAMPLE), hostedOff: caseFor(r.pattern, m)?.kind === "hosted-off" })),
);
/** Gated paths that are not a route of their own: the claudeCode settings section. */
const EXTRA_HOSTED_OFF = [{ method: "PUT", pattern: "/api/settings/claudeCode", url: "/api/settings/claudeCode", hostedOff: true }];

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
		await browserSignIn(page, stack.oidc, USER_A);
		const cookie = await sessionCookie(context);
		expect(cookie, "the browser holds the session cookie").toBeTruthy();
		expect((await pageFetch(page, "/api/chats")).status).toBe(200);
		// The cookie is `<token>.<signature>`, URL-encoded; the table keeps the token.
		const token = decodeURIComponent(cookie!.value).split(".")[0]!;
		const updated = await stack.pg.sql(`WITH u AS (UPDATE ${AUTH_TABLES.session} SET ${AUTH_TABLES.sessionExpires} = now() - interval '1 minute' WHERE ${AUTH_TABLES.sessionToken} = '${token.replace(/'/g, "''")}' RETURNING 1) SELECT count(*) FROM u`, PG_ROLES.database);
		expect(updated, "the session row was found by its token").toBe("1");
		expect((await pageFetch(page, "/api/chats")).status).toBe(401);
		await page.goto(PAGES.chatNew);
		await expect(page).toHaveURL(SIGN_IN_URL);
	});

	test("unauthenticated pages redirect to /sign-in", async ({ page }) => {
		await page.goto(PAGES.chatNew);
		await expect(page).toHaveURL(SIGN_IN_URL);
	});

	test("the sign-in page signs in through the mock IdP and lands on /chat/new", async ({ stack, page, context }) => {
		await browserSignIn(page, stack.oidc, USER_A);
		await expect(page).toHaveURL(CHAT_NEW_URL);
		expect(await sessionCookie(context)).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
		const who = await pageFetch(page, AUTH.getSession);
		expect(JSON.parse(who.text)?.user?.email).toBe(USER_A.email);
	});

	test("the session cookie is not readable from JavaScript (HttpOnly in the browser)", async ({ stack, page, context }) => {
		await browserSignIn(page, stack.oidc, USER_A);
		const cookie = await sessionCookie(context);
		expect(cookie).toBeTruthy();
		const visible = await page.evaluate(() => document.cookie);
		expect(visible).not.toContain(SESSION_COOKIE);
		expect(visible).not.toContain(cookie!.value);
		expect(visible).not.toContain(decodeURIComponent(cookie!.value).split(".")[0]!);
		// Nor through the async Cookie Store API.
		const store = await page.evaluate(async () => {
			const cs = (globalThis as { cookieStore?: { getAll(): Promise<Array<{ name: string }>> } }).cookieStore;
			return cs ? (await cs.getAll()).map((c) => c.name) : [];
		});
		expect(store).not.toContain(SESSION_COOKIE);
	});

	test("sign-out in one tab signs out every other tab and every copy of the cookie", async ({ stack, context }) => {
		const tab1 = await context.newPage();
		await browserSignIn(tab1, stack.oidc, USER_A);
		const tab2 = await context.newPage();
		await tab2.goto(PAGES.chatNew);
		await expect(tab2).toHaveURL(CHAT_NEW_URL);
		expect((await pageFetch(tab2, "/api/chats")).status).toBe(200);
		// The same cookie on another device (a copy taken before sign-out).
		const copy = new ApiClient(stack.url);
		copy.jar.cookies.set(SESSION_COOKIE, (await sessionCookie(context))!.value);
		expect((await copy.request("/api/chats")).status).toBe(200);

		const out = await pageFetch(tab1, AUTH.signOut, { method: "POST", json: {} });
		expect(out.status).toBeLessThan(400);

		// Tab 2 still shows the app, but its next call and its next navigation fail.
		expect((await pageFetch(tab2, "/api/chats")).status).toBe(401);
		await tab2.reload();
		await expect(tab2).toHaveURL(SIGN_IN_URL);
		expect((await copy.request("/api/chats")).status).toBe(401);
		const page = await copy.request(PAGES.chatNew);
		await page.arrayBuffer();
		expect(page.status).toBe(307);
		expect(new URL(page.headers.get("location") ?? "", stack.url).pathname).toBe(PAGES.signIn);
	});
});

test.describe("OAuth state and code binding", () => {
	waitsOn(test, "WS1");

	test("another user's complete callback (their code and state) delivered to my browser gives me no session", async ({ stack }) => {
		// The victim started a sign-in (holds a state cookie for their own flow).
		const victim = new ApiClient(stack.url);
		const mine = await beginSignIn(victim);
		expect(mine.authorizeUrl).toBeTruthy();
		// The attacker completes the IdP step as B, then gets the victim's
		// browser to open the attacker's callback URL (login CSRF).
		const attacker = new ApiClient(stack.url);
		const theirs = await beginSignIn(attacker);
		const attackerCallback = await authorizeAt(stack.oidc, theirs.authorizeUrl!, USER_B);
		const res = await victim.request(attackerCallback.toString());
		await res.arrayBuffer();
		expect(victim.session(), "no session from someone else's state").toBeUndefined();
		const who = await victim.json<{ user?: { email?: string } } | null>(AUTH.getSession);
		expect(who.body?.user?.email).toBeUndefined();
	});

	test("my state with another user's code (code injection) gives no session: PKCE binds the code to its flow", async ({ stack }) => {
		const victim = new ApiClient(stack.url);
		const mine = await beginSignIn(victim);
		const myCallback = await authorizeAt(stack.oidc, mine.authorizeUrl!, USER_A);
		const attacker = new ApiClient(stack.url);
		const theirs = await beginSignIn(attacker);
		const attackerCallback = await authorizeAt(stack.oidc, theirs.authorizeUrl!, USER_B);
		const injected = new URL(myCallback);
		injected.searchParams.set("code", attackerCallback.searchParams.get("code")!);
		const res = await victim.request(injected.toString());
		await res.arrayBuffer();
		const who = await victim.json<{ user?: { email?: string } } | null>(AUTH.getSession);
		expect(who.body?.user?.email, "the victim is never signed in as the attacker").not.toBe(USER_B.email);
		expect(victim.session()).toBeUndefined();
		const exchange = stack.oidc.exchanges.find((e) => e.code === attackerCallback.searchParams.get("code"));
		expect(exchange?.ok ?? false, "the IdP refused the injected code").toBe(false);
	});

	test("the app sends a PKCE verifier at the token endpoint (a normal sign-in passes the IdP's PKCE check)", async ({ stack }) => {
		const { trace } = await signIn(stack.url, stack.oidc, USER_A);
		const code = trace.callbackUrl.searchParams.get("code")!;
		expect(stack.oidc.exchanges.filter((e) => e.code === code)).toEqual([{ code, ok: true }]);
	});
});

test.describe("login CSRF", () => {
	waitsOn(test, "WS1");

	test("a cross-site POST to the sign-in start is refused and starts no flow", async ({ stack, anon }) => {
		const body = JSON.stringify({ provider: MOCK_PROVIDER_ID, callbackURL: PAGES.chatNew });
		const variants: Array<[string, Record<string, string>, string | null]> = [
			["Origin: evil, JSON", { "content-type": "application/json" }, "https://evil.example"],
			["Origin: evil, text/plain (no preflight)", { "content-type": "text/plain" }, "https://evil.example"],
			["Origin: evil, form-encoded (no preflight)", { "content-type": "application/x-www-form-urlencoded" }, "https://evil.example"],
			["Origin: null (sandboxed frame)", { "content-type": "application/json" }, "null"],
			["no Origin, Sec-Fetch-Site: cross-site", { "content-type": "application/json", "sec-fetch-site": "cross-site" }, null],
		];
		const failures: string[] = [];
		for (const [label, headers, origin] of variants) {
			const before = stack.oidc.authorizations.length;
			const res = await anon.request(AUTH.signIn, { method: "POST", body, headers, origin });
			const text = await res.text();
			const setCookies = res.headers.getSetCookie();
			if (res.status !== 403) failures.push(`${label} → ${res.status} ${text.slice(0, 100)}`);
			if (text.includes(new URL(stack.oidc.issuer).host)) failures.push(`${label}: answered with an authorize URL`);
			if (setCookies.length) failures.push(`${label}: set cookies ${setCookies.map((c) => c.split("=")[0]).join(", ")}`);
			if (stack.oidc.authorizations.length !== before) failures.push(`${label}: reached the IdP`);
		}
		expect(failures).toEqual([]);
	});

	test("a cross-site POST to the sign-in form target is refused and starts no flow", async ({ stack, anon }) => {
		const form = new URLSearchParams({ provider: MOCK_PROVIDER_ID, callbackURL: PAGES.chatNew }).toString();
		const variants: Array<[string, string | null, Record<string, string>]> = [
			["Origin: evil", "https://evil.example", {}],
			["Origin: null", "null", {}],
			["no Origin, Sec-Fetch-Site: cross-site", null, { "sec-fetch-site": "cross-site" }],
			["no Origin", null, {}],
		];
		const failures: string[] = [];
		for (const [label, origin, extra] of variants) {
			const before = stack.oidc.authorizations.length;
			const res = await anon.request(AUTH.signInStart, { method: "POST", body: form, headers: { "content-type": "application/x-www-form-urlencoded", ...extra }, origin });
			await res.arrayBuffer();
			const location = res.headers.get("location") ?? "";
			if (res.status !== 403) failures.push(`${label} → ${res.status} ${location}`);
			if (location.includes(new URL(stack.oidc.issuer).host)) failures.push(`${label}: redirected to the IdP`);
			if (res.headers.getSetCookie().length) failures.push(`${label}: set cookies`);
			if (stack.oidc.authorizations.length !== before) failures.push(`${label}: reached the IdP`);
		}
		expect(failures).toEqual([]);
		// Control: the same form from our own origin starts the flow.
		await signInSlot();
		const ok = await anon.request(AUTH.signInStart, { method: "POST", body: form, headers: { "content-type": "application/x-www-form-urlencoded" } });
		await ok.arrayBuffer();
		expect(ok.status).toBe(302);
		expect(new URL(ok.headers.get("location")!).origin).toBe(new URL(stack.oidc.issuer).origin);
	});

	for (const [label, target, enctype, fields] of [
		["the sign-in form target", AUTH.signInStart, "application/x-www-form-urlencoded", `<input name="provider" value="${MOCK_PROVIDER_ID}"><input name="callbackURL" value="/chat/new">`],
		["Better Auth's JSON start", AUTH.signIn, "text/plain", `<input name='{"provider":"${MOCK_PROVIDER_ID}","callbackURL":"/chat/new","x":"' value='"}'>`],
	] as const) {
		test(`a form on another site that auto-submits to ${label} does not sign the browser in`, async ({ stack, page, context }) => {
			const evil = "http://evil.example";
			await page.route(`${evil}/**`, (route) =>
				route.fulfill({ contentType: "text/html", body: `<form id="f" method="POST" enctype="${enctype}" action="${stack.url}${target}">${fields}</form><script>document.getElementById("f").submit()</script>` }),
			);
			const before = stack.oidc.authorizations.length;
			const response = page.waitForResponse((r) => r.url().startsWith(`${stack.url}${target}`));
			await page.goto(`${evil}/login-csrf`);
			const res = await response;
			expect(res.status()).toBe(403);
			await page.waitForLoadState();
			expect(page.url()).not.toContain(new URL(stack.oidc.issuer).host);
			expect(stack.oidc.authorizations.length, "the IdP was never reached").toBe(before);
			expect(await sessionCookie(context)).toBeUndefined();
			expect((await context.cookies(stack.url)).map((c) => c.name)).toEqual([]);
		});
	}
});

test.describe("concurrent sign-ins", () => {
	waitsOn(test, "WS1", "WS2", "WS3");

	test("two users signing in at once on the two instances never get each other's session", async ({ stack }) => {
		const [ida, idb] = stack.instances.map((i) => i.id) as [string, string];
		const rounds = 4;
		for (let round = 0; round < rounds; round++) {
			const a = new ApiClient(stack.url);
			const b = new ApiClient(stack.url);
			const [sa, sb] = await Promise.all([beginSignIn(a), beginSignIn(b)]);
			const [ca, cb] = await Promise.all([authorizeAt(stack.oidc, sa.authorizeUrl!, USER_A), authorizeAt(stack.oidc, sb.authorizeUrl!, USER_B)]);
			// Each callback lands on a different machine, at the same time; swap the machines every round.
			const [ma, mb] = round % 2 ? [idb, ida] : [ida, idb];
			await Promise.all([
				a.request(ca.toString(), { headers: { [FLY.forceInstance]: ma } }).then((r) => r.arrayBuffer()),
				b.request(cb.toString(), { headers: { [FLY.forceInstance]: mb } }).then((r) => r.arrayBuffer()),
			]);
			expect(a.session(), `round ${round}: A got a session`).toBeTruthy();
			expect(b.session(), `round ${round}: B got a session`).toBeTruthy();
			expect(a.session()).not.toBe(b.session());
			// Ask both machines at once, many times, who each cookie belongs to.
			const checks = await Promise.all(
				[a, b, a, b, a, b, a, b].flatMap((client, i) => [ida, idb].map(async (machine) => {
					const who = await client.json<{ user?: { email?: string } } | null>(AUTH.getSession, { headers: { [FLY.forceInstance]: machine } });
					return { expected: i % 2 ? USER_B.email : USER_A.email, got: who.body?.user?.email, machine, status: who.status };
				})),
			);
			for (const c of checks) expect(c.got, `round ${round} via ${c.machine} (${c.status})`).toBe(c.expected);
			// And their data stays apart while both are active.
			const marker = `concurrent-${round}-${Date.now()}`;
			const [chatA] = await Promise.all([a.json<{ id: string }>("/api/chats", { method: "POST", json: { title: `${marker} A` } }), b.json("/api/chats", { method: "POST", json: { title: `${marker} B` } })]);
			expect(chatA.status).toBe(200);
			const [listA, listB] = await Promise.all([a.request("/api/chats").then((r) => r.text()), b.request("/api/chats").then((r) => r.text())]);
			expect(listA).toContain(`${marker} A`);
			expect(listA).not.toContain(`${marker} B`);
			expect(listB).toContain(`${marker} B`);
			expect(listB).not.toContain(`${marker} A`);
			expect((await b.request(`/api/chats/${chatA.body.id}`)).status).toBe(404);
		}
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
				const expected = call.hostedOff ? 404 : 403;
				if (res.status !== expected) failures.push(`${call.method} ${call.pattern} [${label}] → ${res.status} (expected ${expected})`);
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
		const res = await anon.request(AUTH.signIn, { method: "POST", json: { provider: MOCK_PROVIDER_ID, callbackURL: PAGES.chatNew }, origin: "https://evil.example" });
		expect(res.status).toBe(403);
	});
});

test.describe("no session, no API", () => {
	waitsOn(test, "WS1");

	test("every protected API route and method is 401 without a session (404 for routes gated off in hosted mode)", async ({ anon }) => {
		const failures: string[] = [];
		for (const call of [...protectedCalls, ...EXTRA_HOSTED_OFF]) {
			const res = await anon.request(call.url, { method: call.method, ...(MUTATING.has(call.method) ? { json: {} } : {}) });
			const text = await res.text();
			const expected = call.hostedOff ? 404 : 401;
			if (res.status !== expected) failures.push(`${call.method} ${call.pattern} → ${res.status} (expected ${expected}) ${text.slice(0, 120)}`);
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
		// Raw requests: beginSignIn paces itself below the limit.
		const start = async () => {
			const res = await anon.request(AUTH.signIn, { method: "POST", json: { provider: MOCK_PROVIDER_ID, callbackURL: PAGES.chatNew } });
			await res.arrayBuffer();
			return res.status;
		};
		signInLimitExhausted();
		for (let i = 0; i < 30 && !statuses.includes(429); i++) statuses.push(await start());
		signInLimitExhausted();
		expect(statuses).toContain(429);
		const spoofed = await anon.request(AUTH.signIn, { method: "POST", json: { provider: MOCK_PROVIDER_ID, callbackURL: PAGES.chatNew }, headers: { "x-forwarded-for": "203.0.113.77" } });
		expect(spoofed.status).toBe(429);
	});

	test("the limit window passes (later suites can sign in again)", async ({ anon }) => {
		test.setTimeout(120_000);
		await expect.poll(async () => (await beginSignIn(anon)).status, { timeout: 90_000, intervals: [2_000] }).toBe(200);
	});
});

test.describe("mock-oidc in a production build", () => {
	const reason = pendingReason(withStack());
	test.fixme(reason !== undefined, reason ?? "");

	// The build that ships (`npm run build -w @orbitutor/web`, no
	// ORBITUTOR_E2E_BUILD), made here so the check never runs on a stale one.
	test("the production build with ORBITUTOR_E2E=1 refuses to boot or offers no mock-oidc provider", async ({ stack }) => {
		test.setTimeout(900_000);
		await runBuild("production");
		const port = await freePort();
		const home = path.join(stack.root, "prod-check");
		const env = hostedEnv({ machineId: "e2e-prod-check", databaseUrl: stack.databaseUrl, migrationUrl: stack.migrationUrl, publicUrl: `http://127.0.0.1:${port}`, issuer: stack.oidc.issuer, scratchDir: path.join(home, "scratch"), dataDir: path.join(home, "data"), blobDir: path.join(home, "blobs"), modelBaseUrl: stack.model.baseUrl, modelCatalogOrigin: stack.catalog.origin });
		const prod = createAppInstance({ id: "e2e-prod-check", port, home, env, build: "production", bootTimeoutMs: 60_000 });
		try {
			await prod.start();
		} catch {
			expect(prod.log()).toMatch(/mock-oidc|ORBITUTOR_E2E/i);
			return;
		}
		try {
			const res = await new ApiClient(prod.url).request(AUTH.signIn, { method: "POST", json: { provider: MOCK_PROVIDER_ID, callbackURL: PAGES.chatNew } });
			expect(res.status).toBeGreaterThanOrEqual(400);
		} finally {
			await prod.kill();
		}
	});
});
