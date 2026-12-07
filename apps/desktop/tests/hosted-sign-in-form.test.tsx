/**
 * Sign-in without client JS: the /sign-in page renders each provider as a
 * plain HTML form posting to /api/auth/sign-in/start, which asks Better Auth
 * for the authorize URL (state + PKCE) and answers 302 there with Better
 * Auth's cookies. Same-origin only, relative callbackURL only. Real Better
 * Auth on a throwaway Postgres with the mock OIDC provider.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-sign-in-form-")));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });

await import("./helpers/hosted-hooks.ts"); // first: the server package hooks (src/server/hosted/hooks.ts)
const { startTestDb } = await import("./helpers/hosted-pg.ts");
const { AuthBrowser, startHostedSessions } = await import("./helpers/hosted-session.ts");
const { USER_A } = await import("../e2e/stack/mock-oidc.ts");
const { handleSignInStart } = await import("../src/server/hosted/sign-in-start.ts");
const { getSession } = await import("../src/server/hosted/auth.ts");
const { default: SignInPage } = await import("../app/sign-in/page.tsx");

describe("sign-in with a plain form (no client JS)", () => {
	let db: Awaited<ReturnType<typeof startTestDb>>;
	let sessions: Awaited<ReturnType<typeof startHostedSessions>>;
	let ip = 20;

	before(async () => {
		db = await startTestDb();
		sessions = await startHostedSessions(db);
	});

	after(async () => {
		await sessions?.stop();
		await db?.stop();
		fs.rmSync(directory, { recursive: true, force: true });
	});

	function form(fields: Record<string, string>, init: { origin?: string | null; type?: string; cookie?: string } = {}) {
		const headers: Record<string, string> = { "content-type": init.type ?? "application/x-www-form-urlencoded", "fly-client-ip": `198.51.100.${ip++}`, "sec-fetch-site": "same-origin" };
		if (init.origin !== null) headers.origin = init.origin ?? sessions.base;
		if (init.cookie) headers.cookie = init.cookie;
		return new Request(`${sessions.base}/api/auth/sign-in/start`, { method: "POST", headers, body: new URLSearchParams(fields).toString() });
	}

	it("the page renders each provider as a form with provider and callbackURL fields, keeping data-provider", async () => {
		const html = renderToStaticMarkup(await SignInPage({ searchParams: Promise.resolve({}) }));
		assert.match(html, /<form action="\/api\/auth\/sign-in\/start" method="post">/);
		assert.match(html, /<input type="hidden" name="provider" value="mock-oidc"\/>/);
		assert.match(html, /<input type="hidden" name="callbackURL" value="\/chat\/new"\/>/);
		assert.match(html, /<button type="submit" data-provider="mock-oidc"/);
		assert.doesNotMatch(html, /role="alert"/);
		const failed = renderToStaticMarkup(await SignInPage({ searchParams: Promise.resolve({ error: "state_mismatch" }) }));
		assert.match(failed, /role="alert"[^>]*>Sign-in failed\. Try again\.</);
	});

	it("302s to the IdP with state and PKCE, sets Better Auth's cookies, and the callback signs the user in", async () => {
		const res = await handleSignInStart(form({ provider: "mock-oidc", callbackURL: "/chat/new" }));
		assert.equal(res.status, 302);
		assert.equal(res.headers.get("cache-control"), "no-store");
		const authorize = new URL(res.headers.get("location")!);
		assert.equal(authorize.origin, new URL(sessions.oidc.issuer).origin);
		assert.ok(authorize.searchParams.get("state"), "state");
		assert.ok(authorize.searchParams.get("code_challenge"), "PKCE challenge");
		assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
		const browser = new AuthBrowser(sessions.auth, "198.51.100.99", sessions.base);
		for (const raw of res.headers.getSetCookie()) {
			const [pair] = raw.split(";");
			const eq = pair!.indexOf("=");
			browser.cookies.set(pair!.slice(0, eq), pair!.slice(eq + 1));
		}
		sessions.oidc.nextUser(USER_A);
		const idp = await fetch(authorize, { redirect: "manual" });
		await idp.arrayBuffer();
		const callback = await browser.request(idp.headers.get("location")!);
		assert.equal(new URL(callback.headers.get("location")!, sessions.base).pathname, "/chat/new");
		const session = await getSession(new Headers({ cookie: browser.header() }), sessions.auth);
		assert.ok(session?.userId, "signed in");
	});

	it("refuses cross-site and Origin-less posts (403)", async () => {
		assert.equal((await handleSignInStart(form({ provider: "mock-oidc" }, { origin: "https://evil.example" }))).status, 403);
		assert.equal((await handleSignInStart(form({ provider: "mock-oidc" }, { origin: null }))).status, 403);
	});

	it("refuses an unknown provider, a non-form body and non-relative callbackURLs (400)", async () => {
		assert.equal((await handleSignInStart(form({ provider: "google" }))).status, 400);
		assert.equal((await handleSignInStart(form({}))).status, 400);
		assert.equal((await handleSignInStart(form({ provider: "mock-oidc" }, { type: "application/json" }))).status, 400);
		for (const callbackURL of ["https://evil.example/", "//evil.example", "/\\evil.example", "/%2F%2Fevil.example", "chat/new"]) {
			const res = await handleSignInStart(form({ provider: "mock-oidc", callbackURL }));
			assert.equal(res.status, 400, callbackURL);
			assert.equal(res.headers.get("location"), null);
		}
	});

	it("defaults callbackURL to /chat/new", async () => {
		const res = await handleSignInStart(form({ provider: "mock-oidc" }));
		assert.equal(res.status, 302);
		assert.ok(new URL(res.headers.get("location")!).searchParams.get("state"));
	});

	it("desktop: 404", async () => {
		const saved = process.env.ORBITUTOR_HOSTED;
		delete process.env.ORBITUTOR_HOSTED;
		try {
			assert.equal((await handleSignInStart(form({ provider: "mock-oidc" }))).status, 404);
		} finally {
			process.env.ORBITUTOR_HOSTED = saved;
		}
	});
});
