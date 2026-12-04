/**
 * The ChatGPT sign-in (issue 16) against a fake OpenAI with real RS256
 * signatures. No real account, token or network.
 */
import crypto from "node:crypto";

import { API, ChatGPTAuth, ISSUER, type ChatGPTDeps, type SavedState } from "@/lib/chatgpt-auth";
import { askOnce } from "@/lib/chatgpt-reply";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1" };
const CLIENT = "oaiapp_test";
const SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const NOW = 1_800_000_000_000;

function idToken(claims: Record<string, unknown>) {
	const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
	const signed = `${part({ alg: "RS256", kid: "k1" })}.${part({
		iss: ISSUER,
		aud: CLIENT,
		sub: "user-1",
		email: "zoë@example.com",
		exp: NOW / 1000 + 3600,
		...claims,
	})}`;
	return `${signed}.${crypto.sign("RSA-SHA256", Buffer.from(signed), privateKey).toString("base64url")}`;
}

function setup() {
	const t = {
		saved: null as SavedState | null,
		now: NOW,
		authorize: null as URLSearchParams | null,
		grants: [] as URLSearchParams[],
		scope: SCOPE,
		claims: {} as Record<string, unknown>,
		grantError: null as { status: number; body: unknown } | null,
		offline: false,
		saveFails: false,
		listenFails: false,
		revokeStatus: 200,
		stops: 0,
		/** What the learner does on the sign-in page. */
		page: (p: URLSearchParams, back: (query: Record<string, string>) => void) =>
			back({ code: "code-1", client_id: CLIENT, state: p.get("state")! }),
		callback: (_: string) => {},
	};
	const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
	const open = async (url: string) => {
		t.authorize = new URL(url).searchParams;
		const redirect = t.authorize.get("redirect_uri")!;
		t.page(t.authorize, (query) => t.callback(`${redirect}?${new URLSearchParams(query)}`));
	};
	const deps: ChatGPTDeps = {
		fetch: (async (url: string, init?: RequestInit) => {
			if (t.offline) throw new TypeError("offline");
			if (url.endsWith("jwks.json")) return json({ keys: [jwk] });
			if (url.endsWith("openid-configuration"))
				return json({ revocation_endpoint: `${ISSUER}/revoke` });
			if (url === `${ISSUER}/revoke`) return new Response(null, { status: t.revokeStatus });
			const fields = new URLSearchParams(init!.body as string);
			t.grants.push(fields);
			if (t.grantError) return json(t.grantError.body, t.grantError.status);
			return json({
				access_token: `access-${t.grants.length}`,
				refresh_token: `refresh-${t.grants.length}`,
				id_token: idToken({ nonce: t.authorize?.get("nonce"), ...t.claims }),
				expires_in: 3600,
				scope: t.scope,
			});
		}) as typeof fetch,
		now: () => t.now,
		randomBytes: (n) => new Uint8Array(crypto.randomBytes(n)),
		randomUUID: () => crypto.randomUUID(),
		load: async () => t.saved,
		save: async (state) => {
			if (t.saveFails) throw new Error("keychain");
			t.saved = structuredClone(state);
		},
		listen: async (_state, onCallback) => {
			if (t.listenFails) throw new Error("port");
			t.callback = onCallback;
			return 1455;
		},
		stopListening: () => void t.stops++,
		openSheet: open,
		closeSheet: () => {},
		openSafari: open,
		verify: (signed, signature, n, e) => {
			const url = (v: string) => Buffer.from(v, "base64").toString("base64url");
			const key = crypto.createPublicKey({
				key: { kty: "RSA", n: url(n), e: url(e) },
				format: "jwk",
			});
			return crypto.verify(
				"RSA-SHA256",
				Buffer.from(signed),
				key,
				Buffer.from(signature, "base64"),
			);
		},
	};
	return Object.assign(t, { auth: new ChatGPTAuth(deps), deps });
}
const code = (c: string) => expect.objectContaining({ code: c });

it("signs in: OpenAI's parameters, PKCE, and the saved account", async () => {
	const t = setup();
	const account = await t.auth.signIn();
	const p = t.authorize!;
	expect(Object.fromEntries(p)).toMatchObject({
		client_id: "dynamic_agent_client",
		agent_name_hint: "OrbiTutor",
		response_type: "code",
		redirect_uri: "http://127.0.0.1:1455/auth/callback",
		scope: SCOPE,
		resource: API,
		code_challenge_method: "S256",
	});
	const verifier = t.grants[0]!.get("code_verifier")!;
	expect(p.get("code_challenge")).toBe(
		crypto.createHash("sha256").update(verifier).digest("base64url"),
	);
	expect(t.grants[0]!.get("client_id")).toBe(CLIENT);
	expect(account).toMatchObject({
		clientId: CLIENT,
		subject: "user-1",
		email: "zoë@example.com",
		tokens: { accessToken: "access-1", refreshToken: "refresh-1" },
	});
	expect(t.saved!.account).toEqual(account);
	expect(t.saved!.hostId).toBe(p.get("ext_agent_host_id"));
	expect(t.stops).toBe(1);
});

it("the next sign-in uses the saved registration", async () => {
	const t = setup();
	await t.auth.signIn();
	expect(await t.auth.signOut()).toBe(true);
	expect(t.saved!.account).toMatchObject({ clientId: CLIENT });
	expect(t.saved!.account!.tokens).toBeUndefined();
	t.page = (p, back) => back({ code: "code-2", state: p.get("state")! });
	await t.auth.signIn();
	expect(t.authorize!.get("client_id")).toBe(CLIENT);
	expect(t.authorize!.has("agent_name_hint")).toBe(false);
	expect(t.authorize!.has("id_token_hint")).toBe(false);
});

it("forget removes the registration, and an unconfirmed end is reported", async () => {
	const t = setup();
	await t.auth.signIn();
	t.revokeStatus = 500;
	expect(await t.auth.signOut(true)).toBe(false);
	expect(t.saved!.account).toBeNull();
});

it.each<[string, (t: ReturnType<typeof setup>) => void]>([
	[
		"declined",
		(t) => (t.page = (p, back) => back({ error: "access_denied", state: p.get("state")! })),
	],
	["identity", (t) => (t.page = (p, back) => back({ code: "c", state: p.get("state")! }))],
	["identity", (t) => (t.claims = { nonce: "other" })],
	["identity", (t) => (t.claims = { aud: "other" })],
	["identity", (t) => (t.claims = { iss: "https://example.com" })],
	["identity", (t) => (t.claims = { exp: NOW / 1000 - 60 })],
	["identity", (t) => (t.deps.verify = () => false)],
	["plan", (t) => (t.scope = "openid profile email")],
	["network", (t) => (t.offline = true)],
	["identity", (t) => (t.grantError = { status: 400, body: { error: "invalid_grant" } })],
	["unavailable", (t) => (t.grantError = { status: 503, body: {} })],
	["listener", (t) => (t.listenFails = true)],
])("error state %s: nothing is saved", async (want, change) => {
	const t = setup();
	change(t);
	await expect(t.auth.signIn()).rejects.toEqual(code(want));
	expect(t.saved!.account).toBeNull();
	expect(t.stops).toBe(1);
});

it("the Keychain refuses: the sign-in fails with its message", async () => {
	const t = setup();
	await t.auth.account();
	t.saveFails = true;
	await expect(t.auth.signIn()).rejects.toEqual(code("storage"));
	expect(await t.auth.account()).toBeNull();
});

it("a closed sheet and Cancel both end the attempt", async () => {
	const t = setup();
	t.page = () => {};
	await expect(t.auth.signIn()).rejects.toEqual(code("cancelled"));
	const second = t.auth.signIn("safari");
	second.catch(() => {});
	await new Promise((r) => setTimeout(r, 0));
	t.auth.cancel();
	await expect(second).rejects.toEqual(code("cancelled"));
});

it("a different account does not replace the saved one", async () => {
	const t = setup();
	await t.auth.signIn();
	t.claims = { sub: "user-2" };
	await expect(t.auth.signIn()).rejects.toEqual(code("otherAccount"));
	expect(t.saved!.account!.subject).toBe("user-1");
});

it("takes a pasted address of this attempt only", async () => {
	const t = setup();
	let state = "";
	t.page = (p) => void (state = p.get("state")!);
	const signIn = t.auth.signIn("safari");
	await new Promise((r) => setTimeout(r, 0));
	const address = (s: string) =>
		`http://127.0.0.1:1455/auth/callback?code=c&client_id=${CLIENT}&state=${s}`;
	expect(() => t.auth.paste("hello")).toThrow(code("pasted"));
	expect(() => t.auth.paste(address("other"))).toThrow(code("pasted"));
	t.auth.paste(` ${address(state)}\n`);
	expect((await signIn).subject).toBe("user-1");
});

it("refreshes once for two callers, and saves the new tokens", async () => {
	const t = setup();
	await t.auth.signIn();
	expect(await t.auth.accessToken()).toBe("access-1");
	t.now += 3_590_000;
	t.claims = { exp: t.now / 1000 + 3600 };
	expect(await Promise.all([t.auth.accessToken(), t.auth.accessToken()])).toEqual([
		"access-2",
		"access-2",
	]);
	expect(t.grants[1]!.get("refresh_token")).toBe("refresh-1");
	expect(t.saved!.account!.tokens!.refreshToken).toBe("refresh-2");
});

it("an ended sign-in removes the tokens; a lost network keeps them", async () => {
	const t = setup();
	await t.auth.signIn();
	t.offline = true;
	await expect(t.auth.accessToken(true)).rejects.toEqual(code("network"));
	expect(t.saved!.account!.tokens).toBeDefined();
	t.offline = false;
	t.grantError = { status: 400, body: { error: "invalid_grant" } };
	await expect(t.auth.accessToken(true)).rejects.toEqual(code("expired"));
	expect(t.saved!.account!.tokens).toBeUndefined();
});

describe("one reply", () => {
	const models = { models: [{ slug: "hidden" }, { slug: "gpt-test", visibility: "list" }] };
	const fetchWith = (events: string, status = 200) => {
		const bodies: string[] = [];
		const f = (async (url: string, init?: RequestInit) => {
			if (url.endsWith("/models")) return new Response(JSON.stringify(models));
			bodies.push(init!.body as string);
			return new Response(events, { status });
		}) as typeof fetch;
		return { f, bodies };
	};
	const event = (e: object) => `event: x\ndata: ${JSON.stringify(e)}\n\n`;
	const delta = (d: string) => event({ type: "response.output_text.delta", delta: d });

	it("streams the text with the first visible model", async () => {
		const seen: string[] = [];
		const { f, bodies } = fetchWith(
			delta("Blue ") + delta("light.") + event({ type: "response.completed" }),
		);
		const reply = await askOnce(f, "t", "Why?", (s) => seen.push(s));
		expect(reply).toMatchObject({ model: "gpt-test", text: "Blue light." });
		expect(seen).toEqual(["Blue ", "Blue light."]);
		expect(JSON.parse(bodies[0]!)).toMatchObject({ store: false, stream: true });
	});

	it.each([
		["incomplete", delta("Blue"), 200],
		["limit", "", 429],
		["notAllowed", "", 403],
		["expired", "", 401],
		["unavailable", "", 503],
		["request", "", 400],
	])("error state %s", async (want, events, status) => {
		const { f } = fetchWith(events, status);
		await expect(askOnce(f, "t", "Why?", () => {})).rejects.toEqual(code(want));
	});
});
