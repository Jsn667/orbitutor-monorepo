/**
 * Hosted per-user secrets (WS4): the boot guard, the hosted branch of
 * src/server/keys.ts, per-user pi-ai Models whose auth reads only the current
 * user's decrypted keys, and the SSRF-hardened custom endpoint. Keys live in
 * a real Postgres (src/store/pg/auth.ts); the model is a loopback fake that
 * echoes the Authorization header it received.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo, LookupFunction } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { AUTH_PROVIDER_ENV_VARS } from "@orbitutor/core/auth-keys";
import { normalizeContext } from "@earendil-works/pi-ai";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-secrets-"));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
delete process.env.ORBITUTOR_HOSTED;
delete process.env.ORBITUTOR_E2E;
delete process.env.ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN;
// This process only: the hosted boot guard refuses provider keys and proxies.
for (const name of [...AUTH_PROVIDER_ENV_VARS, "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) delete process.env[name];
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

await import("./helpers/hosted-hooks.ts"); // first: the server package hooks (src/server/hosted/hooks.ts)
// The desktop boot registers the Claude Code provider (after LH_DATA_DIR is set).
const { bootDesktop } = await import("../src/server/boot.ts");
bootDesktop();
const keys = await import("@orbitutor/server/server/keys.ts");
const { piModels, piEngineForSpec, openRouterApiKey } = await import("@orbitutor/server/agent/models.ts");
const { configureHostedModels } = await import("../src/server/hosted/models.ts");
const { assertHostedBootEnv, installHostedSecrets, releaseUserSecrets, HostedBootEnvError } = await import("../src/server/hosted/secrets.ts");
const { runAsUser } = await import("../src/server/hosted/user-context.ts");
const { registerUserData, unregisterUserData } = await import("../src/server/hosted/user-data.ts");
const { desktopStores } = await import("../src/server/hosted/active-stores.ts");
const { customProviderMutation } = await import("@orbitutor/server/server/custom-provider-http.ts");
const { discoverModels } = await import("@orbitutor/server/server/custom-provider.ts");
const { BlockedModelAddressError, createHostedModelFetch, e2eAllowedModelOrigin, hostedModelFetch } = await import("../src/server/hosted/model-fetch.ts");
const { KekRing } = await import("../src/server/hosted/crypto.ts");
const { createPgAuthModule } = await import("../src/store/pg/auth.ts");
const { inMemoryStores } = await import("./helpers/in-memory-user-data.ts");
const { startTestDb } = await import("./helpers/hosted-pg.ts");
const { noBlobs, testWriteQueue } = await import("./helpers/pg-write-queue.ts");

type Db = Awaited<ReturnType<typeof startTestDb>>;
let db: Db;
const kek = randomBytes(32);
const ring = new KekRing(new Map([[1, kek]]), 1);
const auth = createPgAuthModule(() => ring);
const ctx = (userId: string) => ({ userId, sessionId: `s-${userId}`, epoch: 1 });
const asUser = <T>(userId: string, fn: () => T) => runAsUser(ctx(userId), fn);
const loaded: string[] = [];

/** The fake model: /v1/models, and chat completions that stream back the
 * Authorization header (slowly, so concurrent turns interleave). */
interface EchoServer { baseUrl: string; origin: string; hits: number; authHeaders: string[]; close(): Promise<void> }
async function startEcho(host = "127.0.0.1"): Promise<EchoServer> {
	const state = { hits: 0, authHeaders: [] as string[] };
	const server = http.createServer((req, res) => {
		state.hits++;
		if (req.method === "GET" && req.url === "/v1/models") {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ data: [{ id: "echo" }] }));
			return;
		}
		const header = req.headers.authorization ?? "";
		state.authHeaders.push(header);
		req.resume();
		req.on("end", async () => {
			res.writeHead(200, { "content-type": "text/event-stream" });
			const send = (delta: object, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "echo", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
			send({ role: "assistant", content: "" });
			for (const part of header.match(/.{1,12}/g) ?? []) {
				await new Promise((resolve) => setTimeout(resolve, 2));
				send({ content: part });
			}
			send({}, "stop");
			res.end("data: [DONE]\n\n");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, host, resolve));
	const { port } = server.address() as AddressInfo;
	const hostPart = host.includes(":") ? `[${host === "::" ? "::1" : host}]` : host;
	return {
		baseUrl: `http://${hostPart}:${port}/v1`,
		origin: `http://${hostPart}:${port}`,
		get hits() { return state.hits; },
		authHeaders: state.authHeaders,
		close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
	};
}

async function loadUser(userId: string) {
	await db.createUser(userId);
	const snapshot = await db.asUser(userId, (client) => auth.load(client, userId));
	const queue = testWriteQueue(db, userId);
	const pg = auth.create(snapshot, { userId, queue, blobs: noBlobs });
	const stores = inMemoryStores(desktopStores, userId);
	stores.authStore = pg.authStore;
	stores.customAuthStore = pg.customAuthStore;
	registerUserData(userId, { stores, scratchDir: directory, flush: () => queue.flush(), dispose: async () => {} });
	loaded.push(userId);
	return { stores, queue };
}

function connect(baseUrl: string, key: string): Promise<Response> {
	return customProviderMutation(new Request("http://localhost/api/custom-provider", {
		method: "POST",
		headers: { "content-type": "application/json", origin: "http://localhost", "if-match": etag() },
		body: JSON.stringify({ baseUrl, authMode: "apiKey", key }),
	}));
}
// The route's etag for the current user (GET is synchronous).
const { customProviderGet } = await import("@orbitutor/server/server/custom-provider-http.ts");
const etag = () => customProviderGet(new Request("http://localhost/api/custom-provider")).headers.get("etag")!;

async function turn(): Promise<string> {
	const engine = piEngineForSpec({ provider: "custom", id: "echo" });
	const stream = engine.streamFn(engine.model, normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: Date.now() }] }), {});
	const message = await stream.result();
	if (message.stopReason === "error") throw new Error(message.errorMessage);
	return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

const key = (label: string) => `sk-test-${label}-${randomBytes(16).toString("hex")}`;

before(async () => { db = await startTestDb(); });
after(async () => {
	await db?.stop();
	fs.rmSync(directory, { recursive: true, force: true });
});
afterEach(() => {
	for (const userId of loaded.splice(0)) { unregisterUserData(userId); releaseUserSecrets(userId); }
	delete process.env.ORBITUTOR_HOSTED;
	delete process.env.ORBITUTOR_E2E;
	delete process.env.ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN;
	configureHostedModels(undefined);
});

describe("hosted boot guard", () => {
	it("refuses any model provider key or proxy variable, naming it but never its value", () => {
		const value = "sk-should-never-appear-0123456789";
		for (const name of ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "https_proxy"]) {
			assert.throws(() => assertHostedBootEnv({ [name]: value }), (error: unknown) => {
				assert.ok(error instanceof HostedBootEnvError);
				assert.match(error.message, new RegExp(`\\b${name}\\b`));
				assert.equal(error.message.includes(value), false);
				return true;
			});
		}
		assert.throws(() => assertHostedBootEnv({ GEMINI_API_KEY: "" }), /GEMINI_API_KEY/, "set-but-empty still counts");
		assert.doesNotThrow(() => assertHostedBootEnv({ ORBITUTOR_HOSTED: "1", DEEPGRAM_API_KEY: undefined, NO_PROXY: "x" }));
	});

	it("installHostedSecrets runs the guard against process.env", () => {
		process.env.OPENAI_API_KEY = "sk-boot-guard";
		try {
			assert.throws(() => installHostedSecrets(), /OPENAI_API_KEY is set/);
		} finally {
			delete process.env.OPENAI_API_KEY;
		}
		assert.doesNotThrow(() => installHostedSecrets());
	});
});

describe("hosted keys (src/server/keys.ts)", () => {
	it("reads and writes only the current user's store, never process.env, and returns masked values", async () => {
		process.env.ORBITUTOR_HOSTED = "1";
		installHostedSecrets();
		await loadUser("k-alice");
		await loadUser("k-bob");
		const a = key("alice");
		const envBefore = { ...process.env };
		asUser("k-alice", () => {
			const saved = keys.saveKey("OPENAI_API_KEY", a);
			assert.equal(saved.ok, true);
			assert.equal(keys.keyValue("OPENAI_API_KEY"), a);
			assert.equal(keys.providerKeyPresent("openai"), true);
			const row = keys.keyStatuses().find((s) => s.id === "OPENAI_API_KEY");
			assert.equal(row?.source, "file");
			assert.match(row!.masked!, new RegExp(`^…${a.slice(-4)}`));
			assert.equal(JSON.stringify(keys.keyStatuses()).includes(a.slice(0, -4)), false);
		});
		assert.deepEqual({ ...process.env }, envBefore, "no key was reflected into process.env");
		asUser("k-bob", () => {
			assert.equal(keys.keyValue("OPENAI_API_KEY"), undefined);
			assert.equal(keys.providerKeyPresent("openai"), false);
			assert.equal(keys.keyStatuses().some((s) => s.id === "OPENAI_API_KEY"), false);
		});
		process.env.OPENROUTER_API_KEY = "sk-machine-env";
		try {
			asUser("k-bob", () => assert.equal(keys.keyValue("OPENROUTER_API_KEY"), undefined, "the environment is not a key source"));
		} finally {
			delete process.env.OPENROUTER_API_KEY;
		}
		asUser("k-alice", () => {
			keys.deleteKey("OPENAI_API_KEY");
			assert.equal(keys.keyValue("OPENAI_API_KEY"), undefined);
		});
		assert.throws(() => keys.keyValue("OPENAI_API_KEY"), /No user context/);
		keys.initAuthEnv();
		assert.deepEqual({ ...process.env }, envBefore, "initAuthEnv is a no-op when hosted");
	});
});

describe("hosted per-user models (src/agent/models.ts)", () => {
	it("gives each user their own collection whose auth reads only their keys", async () => {
		process.env.ORBITUTOR_HOSTED = "1";
		installHostedSecrets();
		const alice = await loadUser("m-alice");
		const bob = await loadUser("m-bob");
		const ka = key("alice"), kb = key("bob");
		alice.stores.authStore.setAuthVar("OPENAI_API_KEY", ka);
		alice.stores.authStore.setAuthVar("OPENROUTER_API_KEY", ka);
		bob.stores.authStore.setAuthVar("OPENAI_API_KEY", kb);
		const [authA, authB] = await Promise.all([
			asUser("m-alice", () => piModels().getAuth("openai")),
			asUser("m-bob", () => piModels().getAuth("openai")),
		]);
		assert.equal(authA?.auth.apiKey, ka);
		assert.equal(authB?.auth.apiKey, kb);
		assert.equal(asUser("m-alice", () => openRouterApiKey()), ka);
		assert.equal(asUser("m-bob", () => openRouterApiKey()), undefined);
		assert.notEqual(asUser("m-alice", () => piModels()), asUser("m-bob", () => piModels()));
		assert.equal(asUser("m-alice", () => piModels()), asUser("m-alice", () => piModels()), "cached per user");
		await asUser("m-bob", async () => assert.equal(await piModels().getAuth("anthropic"), undefined));
	});

	it("registers only plain-key providers: no ambient-credential, subscription or CLI providers", async () => {
		process.env.ORBITUTOR_HOSTED = "1";
		installHostedSecrets();
		await loadUser("m-carol");
		const ids = asUser("m-carol", () => piModels().getProviders().map((p) => p.id));
		for (const absent of ["amazon-bedrock", "google-vertex", "azure", "github-copilot", "openai-codex", "claude-code"]) assert.equal(ids.includes(absent), false, absent);
		assert.ok(ids.includes("openai") && ids.includes("anthropic") && ids.includes("openrouter"));
	});

	it("fails closed: no user, an unloaded user, or an unconfigured source all throw", async () => {
		process.env.ORBITUTOR_HOSTED = "1";
		assert.throws(() => piModels(), /Hosted models are not configured/);
		installHostedSecrets();
		assert.throws(() => piModels(), /No user context/);
		asUser("m-nobody", () => assert.throws(() => piModels(), /not loaded/));
	});

	it("a collection never answers for another user's context", async () => {
		process.env.ORBITUTOR_HOSTED = "1";
		installHostedSecrets();
		const alice = await loadUser("m-dave");
		await loadUser("m-erin");
		alice.stores.authStore.setAuthVar("OPENAI_API_KEY", key("dave"));
		const daves = asUser("m-dave", () => piModels());
		await asUser("m-erin", () => assert.rejects(daves.getAuth("openai"), /another user/));
	});

	it("evicts a user's collection", async () => {
		process.env.ORBITUTOR_HOSTED = "1";
		installHostedSecrets();
		await loadUser("m-frank");
		const first = asUser("m-frank", () => piModels());
		releaseUserSecrets("m-frank");
		assert.equal(first.getProviders().length, 0);
		assert.notEqual(asUser("m-frank", () => piModels()), first);
	});
});

describe("two users interleaving turns through one fake endpoint", () => {
	it("each request carries its own user's key, never the other's", async () => {
		const echo = await startEcho();
		try {
			process.env.ORBITUTOR_HOSTED = "1";
			process.env.ORBITUTOR_E2E = "1";
			process.env.ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN = echo.origin;
			installHostedSecrets();
			const alice = await loadUser("t-alice");
			const bob = await loadUser("t-bob");
			const ka = key("alice"), kb = key("bob");
			for (const [userId, k] of [["t-alice", ka], ["t-bob", kb]] as const) {
				const res = await asUser(userId, () => connect(echo.baseUrl, k));
				assert.equal(res.status, 200, await res.clone().text());
			}
			await Promise.all([alice.queue.flush(), bob.queue.flush()]);
			const runs: Array<readonly [string, string]> = Array.from({ length: 12 }, (_, i) => (i % 2 ? ["t-bob", kb] : ["t-alice", ka]));
			const results = await Promise.all(runs.map(([userId]) => asUser(userId, () => turn())));
			runs.forEach(([userId, k], i) => {
				const other = k === ka ? kb : ka;
				assert.equal(results[i], `Bearer ${k}`, `${userId} turn ${i}`);
				assert.equal(results[i]!.includes(other), false);
			});
			assert.equal(echo.authHeaders.filter((h) => h === `Bearer ${ka}`).length, 6);
			assert.equal(echo.authHeaders.filter((h) => h === `Bearer ${kb}`).length, 6);
			// Both keys are encrypted at rest.
			const rows = await db.ownerPool.query("SELECT t::text AS row FROM user_secrets t WHERE user_id IN ('t-alice', 't-bob')");
			assert.ok(rows.rows.length >= 4);
			for (const { row } of rows.rows) assert.equal(row.includes(ka) || row.includes(kb), false);
		} finally {
			await echo.close();
		}
	});
});

describe("hosted custom endpoint SSRF", () => {
	const fakeDns = (address: string): LookupFunction => (_host, _options, callback) => {
		(callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address, family: address.includes(":") ? 6 : 4 }]);
	};

	it("refuses IP-literal loopback, private, link-local/metadata and unique-local IPv6 before connecting", async () => {
		const request = createHostedModelFetch({ resolve: () => assert.fail("no DNS for IP literals") });
		for (const url of ["http://127.0.0.1:9/v1/models", "http://[::1]:9/v1/models", "http://10.1.2.3/v1/models", "http://169.254.169.254/latest/meta-data/", "http://[fd00::1]/v1/models", "http://192.168.1.1/", "http://172.16.0.1/", "http://[::ffff:127.0.0.1]/", "http://0x7f000001/", "http://[fe80::1]/"]) {
			await assert.rejects(request(url), BlockedModelAddressError, url);
		}
	});

	it("refuses a hostname that resolves to a non-public address, without connecting", async () => {
		const echo = await startEcho();
		try {
			const port = new URL(echo.origin).port;
			for (const address of ["127.0.0.1", "169.254.169.254", "10.0.0.8", "fd00::5", "::1"]) {
				const request = createHostedModelFetch({ resolve: fakeDns(address) });
				await assert.rejects(request(`http://models.example.test:${port}/v1/models`), BlockedModelAddressError, address);
			}
			// The real resolver: localhost is loopback.
			await assert.rejects(hostedModelFetch(`http://localhost:${port}/v1/models`), BlockedModelAddressError);
			assert.equal(echo.hits, 0, "no request reached the loopback server");
		} finally {
			await echo.close();
		}
	});

	it("the connect route refuses a loopback endpoint, even with manual model ids", async () => {
		const echo = await startEcho();
		try {
			process.env.ORBITUTOR_HOSTED = "1";
			installHostedSecrets();
			await loadUser("s-alice");
			const found = await asUser("s-alice", () => discoverModels(echo.baseUrl, "k"));
			assert.deepEqual(found, { ok: false, error: "refusing to connect to a private or local address", fatal: true });
			const res = await asUser("s-alice", () => customProviderMutation(new Request("http://localhost/api/custom-provider", {
				method: "POST",
				headers: { "content-type": "application/json", origin: "http://localhost", "if-match": etag() },
				body: JSON.stringify({ baseUrl: echo.baseUrl, authMode: "apiKey", key: "k", manualModels: "echo" }),
			})));
			assert.equal(res.status, 502);
			assert.equal(echo.hits, 0);
		} finally {
			await echo.close();
		}
	});

	it("honours the e2e origin only with ORBITUTOR_E2E=1 outside production, and only that origin", () => {
		const origin = "http://127.0.0.1:4010";
		assert.equal(e2eAllowedModelOrigin({ ORBITUTOR_E2E: "1", NODE_ENV: "test", ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN: `${origin}/v1` }), origin);
		assert.equal(e2eAllowedModelOrigin({ ORBITUTOR_E2E: "1", NODE_ENV: "production", ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN: origin }), undefined);
		assert.equal(e2eAllowedModelOrigin({ NODE_ENV: "test", ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN: origin }), undefined);
		assert.equal(e2eAllowedModelOrigin({ ORBITUTOR_E2E: "1", NODE_ENV: "test", ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN: "not a url" }), undefined);
	});

	it("the e2e allowance reaches only the named origin, and refuses its redirects", async () => {
		const echo = await startEcho();
		const other = await startEcho();
		try {
			const env = { ORBITUTOR_E2E: "1", NODE_ENV: "test", ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN: echo.origin };
			const request = createHostedModelFetch({ env: () => env });
			assert.equal((await request(`${echo.baseUrl}/models`)).status, 200);
			await assert.rejects(request(`${other.baseUrl}/models`), BlockedModelAddressError);
			assert.equal(other.hits, 0);
			const prod = createHostedModelFetch({ env: () => ({ ...env, NODE_ENV: "production" }) });
			await assert.rejects(prod(`${echo.baseUrl}/models`), BlockedModelAddressError);
		} finally {
			await Promise.all([echo.close(), other.close()]);
		}
	});
});

describe("desktop behaviour is unchanged", () => {
	it("one shared collection, env-backed OpenRouter key, no user context needed", () => {
		assert.equal(process.env.ORBITUTOR_HOSTED, undefined);
		assert.equal(piModels(), piModels());
		assert.ok(piModels().getProvider("claude-code"), "desktop keeps the Claude Code provider");
		process.env.OPENROUTER_API_KEY = "sk-desktop-env";
		try {
			assert.equal(openRouterApiKey(), "sk-desktop-env");
			assert.equal(keys.keyValue("OPENROUTER_API_KEY"), "sk-desktop-env");
		} finally {
			delete process.env.OPENROUTER_API_KEY;
		}
	});
});
