import crypto from "node:crypto";
import { expect, test } from "@playwright/test";
import { MOCK_CLIENT_ID } from "../contracts.ts";
import { startMockOidc, USER_A, USER_B, type MockOidc } from "../stack/mock-oidc.ts";

let oidc: MockOidc;
test.beforeAll(async () => {
	oidc = await startMockOidc();
});
test.afterAll(async () => {
	await oidc.stop();
});

const b64url = (buf: Buffer) => buf.toString("base64url");
const claimsOf = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString("utf8")) as Record<string, unknown>;

async function authorize(user = USER_A) {
	const verifier = b64url(crypto.randomBytes(32));
	const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
	const state = b64url(crypto.randomBytes(16));
	const discovery = (await (await fetch(`${oidc.issuer}/.well-known/openid-configuration`)).json()) as Record<string, string>;
	const url = new URL(discovery.authorization_endpoint!);
	url.search = new URLSearchParams({
		response_type: "code",
		client_id: MOCK_CLIENT_ID,
		redirect_uri: "http://localhost:1/cb",
		scope: "openid email profile",
		state,
		code_challenge: challenge,
		code_challenge_method: "S256",
	}).toString();
	oidc.nextUser(user);
	const res = await fetch(url, { redirect: "manual" });
	const location = new URL(res.headers.get("location")!);
	return { res, location, verifier, state, discovery };
}

async function exchange(tokenEndpoint: string, code: string, verifier: string) {
	const res = await fetch(tokenEndpoint, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: "http://localhost:1/cb", client_id: MOCK_CLIENT_ID, client_secret: "x" }).toString(),
	});
	return { status: res.status, body: (await res.json()) as Record<string, string> };
}

test("discovery advertises the endpoints and S256 PKCE", async () => {
	const { discovery } = await authorize();
	expect(discovery.issuer).toBe(oidc.issuer);
	expect(discovery.code_challenge_methods_supported).toContain("S256");
	for (const k of ["authorization_endpoint", "token_endpoint", "userinfo_endpoint", "jwks_uri"]) expect(discovery[k], k).toMatch(/^http:\/\/127\.0\.0\.1:/);
});

test("authorize redirects at once with a code and the caller's state, and records the request", async () => {
	const before = oidc.authorizations.length;
	const { res, location, state } = await authorize(USER_A);
	expect(res.status).toBe(302);
	expect(location.origin + location.pathname).toBe("http://localhost:1/cb");
	expect(location.searchParams.get("state")).toBe(state);
	expect(location.searchParams.get("code")).toBeTruthy();
	const recorded = oidc.authorizations[before]!;
	expect(recorded.url.searchParams.get("code_challenge_method")).toBe("S256");
	expect(recorded.user).toEqual(USER_A);
});

test("tokens and userinfo carry the user chosen with nextUser", async () => {
	for (const user of [USER_A, USER_B]) {
		const { location, verifier, discovery } = await authorize(user);
		const { status, body } = await exchange(discovery.token_endpoint!, location.searchParams.get("code")!, verifier);
		expect(status).toBe(200);
		const id = claimsOf(body.id_token!);
		expect(id).toMatchObject({ sub: user.sub, email: user.email, iss: oidc.issuer });
		const info = await fetch(discovery.userinfo_endpoint!, { headers: { authorization: `Bearer ${body.access_token}` } });
		expect(await info.json()).toMatchObject({ sub: user.sub, email: user.email, name: user.name });
	}
});

test("a code is single-use, like a real IdP", async () => {
	const { location, verifier, discovery } = await authorize(USER_A);
	const code = location.searchParams.get("code")!;
	expect((await exchange(discovery.token_endpoint!, code, verifier)).status).toBe(200);
	const replay = await exchange(discovery.token_endpoint!, code, verifier);
	// Refused either by the library (its PKCE challenge is consumed) or by
	// the single-use hook; never a second set of tokens.
	expect(replay.status).toBe(400);
	expect(replay.body.access_token).toBeUndefined();
	expect(replay.body.id_token).toBeUndefined();
});

test("a replayed code without PKCE hits the single-use hook", async () => {
	oidc.nextUser(USER_A);
	const discovery = (await (await fetch(`${oidc.issuer}/.well-known/openid-configuration`)).json()) as Record<string, string>;
	const url = new URL(discovery.authorization_endpoint!);
	url.search = new URLSearchParams({ response_type: "code", client_id: MOCK_CLIENT_ID, redirect_uri: "http://localhost:1/cb", scope: "openid", state: "s" }).toString();
	const code = new URL((await fetch(url, { redirect: "manual" })).headers.get("location")!).searchParams.get("code")!;
	const post = () =>
		fetch(discovery.token_endpoint!, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: "http://localhost:1/cb", client_id: MOCK_CLIENT_ID }).toString(),
		});
	expect((await post()).status).toBe(200);
	const replay = await post();
	expect(replay.status).toBe(400);
	expect(((await replay.json()) as { error?: string }).error).toBe("invalid_grant");
	expect(oidc.exchanges.at(-1)).toMatchObject({ code, ok: false });
});

test("a wrong PKCE verifier is refused", async () => {
	const { location, discovery } = await authorize(USER_A);
	const res = await exchange(discovery.token_endpoint!, location.searchParams.get("code")!, b64url(crypto.randomBytes(32)));
	expect(res.status).toBeGreaterThanOrEqual(400);
});

test("userForState binds an authorize request to a user, whatever nextUser says", async () => {
	const discovery = (await (await fetch(`${oidc.issuer}/.well-known/openid-configuration`)).json()) as Record<string, string>;
	const verifier = b64url(crypto.randomBytes(32));
	const url = new URL(discovery.authorization_endpoint!);
	url.search = new URLSearchParams({ response_type: "code", client_id: MOCK_CLIENT_ID, redirect_uri: "http://localhost:1/cb", scope: "openid", state: "bound-to-b", code_challenge: b64url(crypto.createHash("sha256").update(verifier).digest()), code_challenge_method: "S256" }).toString();
	oidc.userForState("bound-to-b", USER_B);
	oidc.nextUser(USER_A);
	const code = new URL((await fetch(url, { redirect: "manual" })).headers.get("location")!).searchParams.get("code")!;
	const { status, body } = await exchange(discovery.token_endpoint!, code, verifier);
	expect(status).toBe(200);
	expect(claimsOf(body.id_token!)).toMatchObject({ sub: USER_B.sub });
});

test("userinfo without a token it issued is 401", async () => {
	const { discovery } = await authorize();
	const res = await fetch(discovery.userinfo_endpoint!, { headers: { authorization: "Bearer forged" } });
	expect(res.status).toBe(401);
});

test("idTokenFor mints a signed token for negative tests", async () => {
	const token = await oidc.idTokenFor(USER_B, { exp: 1 });
	expect(claimsOf(token)).toMatchObject({ sub: USER_B.sub, aud: MOCK_CLIENT_ID, exp: 1 });
});
