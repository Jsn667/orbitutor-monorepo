/**
 * The web app's smoke run (WS14): one real server against the local
 * Postgres cluster, a mock OIDC provider and the fake OpenAI-compatible
 * model, driven over HTTP like a browser would.
 *
 *   sign in → /chat/new renders → connect the fake model with a key →
 *   send a message → streamed reply → reload the chat page (history) →
 *   restart the server (SIGTERM drain) → history is still there (Postgres)
 *
 * Run from the repo root:
 *   npm run smoke -w @orbitutor/web                  `npm run dev` (next dev)
 *   npm run smoke -w @orbitutor/web -- --mode start  the standalone production
 *     build made by `npm run build:e2e -w @orbitutor/web` (.next-e2e): the
 *     mock sign-in runs only in that build. When the normal build exists
 *     (.next, `npm run build -w @orbitutor/web`), it also checks that the
 *     normal build refuses the mock sign-in.
 *
 * It starts `npm run db`, applies migrations, starts the server on a free
 * port, and stops everything it started (the servers, the IdP, the fake
 * model and the dev cluster) at the end, also on failure. Temp dirs are
 * removed. Never touches real data folders. Fails when a tracked file
 * changed while the servers ran.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { startMockOidc, USER_A, type MockOidc } from "../tests/helpers/e2e-stack.ts";
import { startFakeProvider, type FakeProvider } from "@orbitutor/server/testing/helpers/fake-openai-provider.ts";
import { isolatedEnv } from "../e2e/stack/ports.ts";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(APP, "..", "..");
const SESSION_COOKIE = "__Secure-better-auth.session_token";
const DATABASE_URL = "postgres://orbitutor_app:orbitutor_app_dev@127.0.0.1:54329/orbitutor";
const DATABASE_MIGRATION_URL = "postgres://orbitutor_owner:orbitutor_owner_dev@127.0.0.1:54329/orbitutor";
const REPLY = "Hello from the fake tutor. Let us start with vectors.";
const BOOT_TIMEOUT_MS = 240_000;
const mode = process.argv.includes("--mode") ? process.argv[process.argv.indexOf("--mode") + 1] : "dev";
if (mode !== "dev" && mode !== "start") throw new Error(`--mode must be dev or start (got ${mode})`);
/** The standalone server of a build (`.next` = build, `.next-e2e` = build:e2e). */
const standaloneServer = (distDir: string) => path.join(APP, distDir, "standalone", "apps", "web", "server.js");
const tracked = () => execFileSync("git", ["status", "--porcelain", "--", "apps", "packages", "package.json", "package-lock.json"], { cwd: REPO, encoding: "utf8" });

const step = (text: string) => console.log(`\n▶ ${text}`);
const ok = (text: string) => console.log(`  ✓ ${text}`);
function check(condition: unknown, text: string): asserts condition {
	if (!condition) throw new Error(`FAILED: ${text}`);
	ok(text);
}

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.unref();
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address() as net.AddressInfo;
			server.close(() => resolve(port));
		});
	});
}

/** A minimal browser: a cookie jar, Origin on mutations, no auto-redirects. */
class Browser {
	cookies = new Map<string, string>();
	constructor(public base: string) {}
	header() {
		return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
	}
	async request(target: string, init: { method?: string; json?: unknown; form?: Record<string, string>; headers?: Record<string, string> } = {}) {
		const method = init.method ?? (init.json === undefined && init.form === undefined ? "GET" : "POST");
		const headers: Record<string, string> = { ...init.headers };
		const url = new URL(target, this.base);
		if (url.origin === new URL(this.base).origin) {
			const cookie = this.header();
			if (cookie) headers.cookie = cookie;
			if (method !== "GET" && method !== "HEAD") headers.origin = new URL(this.base).origin;
		}
		if (init.json !== undefined) headers["content-type"] = "application/json";
		if (init.form !== undefined) headers["content-type"] = "application/x-www-form-urlencoded";
		const body = init.json !== undefined ? JSON.stringify(init.json) : init.form !== undefined ? new URLSearchParams(init.form).toString() : undefined;
		const res = await fetch(url, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(300_000) });
		for (const raw of res.headers.getSetCookie()) {
			const [pair] = raw.split(";");
			const eq = pair!.indexOf("=");
			const name = pair!.slice(0, eq);
			const value = pair!.slice(eq + 1);
			if (value === "" || /max-age=0/i.test(raw)) this.cookies.delete(name);
			else this.cookies.set(name, value);
		}
		return res;
	}
	async json<T = any>(target: string, init: { method?: string; json?: unknown; headers?: Record<string, string> } = {}) {
		const res = await this.request(target, init);
		const text = await res.text();
		let body: T;
		try { body = JSON.parse(text) as T; } catch { body = text as unknown as T; }
		return { status: res.status, headers: res.headers, body };
	}
}

/** Read an SSE response until [DONE]; returns the text deltas joined. */
async function readTurn(res: Response, timeoutMs = 60_000): Promise<{ text: string; frames: number; updates: number; done: boolean }> {
	let updates = 0;
	if (!res.body) return { text: "", frames: 0, updates, done: false };
	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let text = "";
	let frames = 0;
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const next = await Promise.race([reader.read(), new Promise<"timeout">((r) => setTimeout(() => r("timeout"), Math.max(1, deadline - Date.now())))]);
		if (next === "timeout" || next.done) break;
		buffer += decoder.decode(next.value, { stream: true });
		let cut: number;
		while ((cut = buffer.indexOf("\n\n")) >= 0) {
			const block = buffer.slice(0, cut);
			buffer = buffer.slice(cut + 2);
			for (const line of block.split("\n")) {
				if (!line.startsWith("data: ")) continue;
				const data = line.slice(6);
				if (data === "[DONE]") {
					await reader.cancel().catch(() => undefined);
					return { text, frames, updates, done: true };
				}
				frames++;
				try {
					// pi agent events; message updates carry the message so far.
					const event = JSON.parse(data) as { type?: string; message?: { role?: string; content?: Array<{ type: string; text?: string }> } };
					if ((event.type === "message_update" || event.type === "message_end") && event.message?.role === "assistant") {
						if (event.type === "message_update") updates++;
						text = (event.message.content ?? []).filter((part) => part.type === "text").map((part) => part.text ?? "").join("");
					}
				} catch { /* not JSON */ }
			}
		}
	}
	await reader.cancel().catch(() => undefined);
	return { text, frames, updates, done: false };
}

interface Server {
	child: ChildProcess;
	log: () => string;
	stop(graceMs?: number): Promise<number | null>;
}

/** `dev`: `npm run dev` (next dev). `start`/`refuse`: the standalone server
 * of the build:e2e / normal build, as production runs it. */
async function startServer(port: number, env: Record<string, string | undefined>, kind: "dev" | "start" | "refuse" = mode as "dev" | "start"): Promise<Server> {
	let output = "";
	const entry = kind === "dev" ? undefined : standaloneServer(kind === "start" ? ".next-e2e" : ".next");
	const child = entry
		? spawn(process.execPath, [entry], {
			cwd: path.dirname(entry),
			env: { ...env, NODE_ENV: "production", PORT: String(port), HOSTNAME: "localhost", NEXT_MANUAL_SIG_HANDLE: "1", FLY_MACHINE_ID: "smoke-machine" } as NodeJS.ProcessEnv,
			stdio: ["ignore", "pipe", "pipe"],
			detached: true,
		})
		: spawn("npm", ["run", "dev", "-w", "@orbitutor/web", "--", "--port", String(port)], {
			cwd: REPO,
			env: env as NodeJS.ProcessEnv,
			stdio: ["ignore", "pipe", "pipe"],
			detached: true,
		});
	child.stdout!.on("data", (b: Buffer) => (output += b.toString()));
	child.stderr!.on("data", (b: Buffer) => (output += b.toString()));
	let exitCode: number | null | undefined;
	const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => { exitCode = code; resolve(code); }));
	const groupAlive = () => {
		try { process.kill(-child.pid!, 0); return true; } catch { return false; }
	};
	const server: Server = {
		child,
		log: () => output,
		async stop(graceMs = 60_000) {
			if (exitCode !== undefined && !groupAlive()) return exitCode;
			try { process.kill(-child.pid!, "SIGTERM"); } catch { /* gone */ }
			const deadline = Date.now() + graceMs;
			while (Date.now() < deadline && groupAlive()) await new Promise((r) => setTimeout(r, 200));
			if (groupAlive()) {
				try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ }
			}
			return await Promise.race([exited, new Promise<null>((r) => setTimeout(() => r(null), 5_000))]);
		},
	};
	const deadline = Date.now() + BOOT_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (exitCode !== undefined) throw new Error(`the ${kind} server exited (${exitCode}) before it was ready:\n${output.slice(-6000)}`);
		try {
			const res = await fetch(`http://localhost:${port}/api/healthz`, { signal: AbortSignal.timeout(120_000) });
			await res.arrayBuffer();
			if (res.status === 200) return server;
		} catch { /* not up yet */ }
		await new Promise((r) => setTimeout(r, 500));
	}
	await server.stop(5_000);
	throw new Error(`the ${kind} server was not ready within ${BOOT_TIMEOUT_MS / 1000}s:\n${output.slice(-6000)}`);
}

async function signIn(browser: Browser, oidc: MockOidc) {
	// What the page's plain form posts (works before hydration).
	const start = await browser.request("/api/auth/sign-in/start", { form: { provider: "mock-oidc", callbackURL: "/chat/new" }, headers: { "sec-fetch-site": "same-origin" } });
	await start.arrayBuffer();
	const idpUrl = start.headers.get("location") ?? "";
	check(start.status === 302 && idpUrl.startsWith(oidc.issuer), `the sign-in form redirects to the IdP (${start.status} ${idpUrl.slice(0, 80)})`);
	oidc.nextUser(USER_A);
	const authorize = await fetch(idpUrl, { redirect: "manual", signal: AbortSignal.timeout(300_000) });
	await authorize.arrayBuffer();
	const callback = authorize.headers.get("location");
	check(callback, "the IdP redirects back with a code");
	const landed = await browser.request(callback);
	await landed.arrayBuffer();
	check(landed.status === 302 && new URL(landed.headers.get("location")!, browser.base).pathname === "/chat/new", `the callback lands on /chat/new (${landed.status} ${landed.headers.get("location")})`);
	check(browser.cookies.has(SESSION_COOKIE), "a session cookie is set");
}

async function main() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "orbitutor-web-smoke-"));
	const cleanups: Array<() => Promise<unknown> | unknown> = [];
	let server: Server | undefined;
	let failed = false;
	const before = tracked();
	try {
		if (mode === "start" && !fs.existsSync(standaloneServer(".next-e2e"))) throw new Error("No build:e2e build: run `npm run build:e2e -w @orbitutor/web` first.");
		step("Postgres cluster and migrations");
		execFileSync(process.execPath, [path.join(APP, "scripts", "db.mjs"), "start"], { stdio: "inherit" });
		cleanups.push(() => execFileSync(process.execPath, [path.join(APP, "scripts", "db.mjs"), "stop"], { stdio: "inherit" }));
		execFileSync(process.execPath, [path.join(APP, "scripts", "migrate.mjs")], { stdio: "inherit", env: { ...process.env, DATABASE_MIGRATION_URL } });

		step("Mock IdP and fake model");
		const oidc = await startMockOidc();
		cleanups.push(() => oidc.stop());
		const model: FakeProvider = await startFakeProvider({ script: { prober: [{ text: REPLY, chunkSize: 8, chunkDelayMs: 150 }], teacher: [{ text: REPLY, chunkSize: 8, chunkDelayMs: 150 }] } });
		cleanups.push(() => model.close());
		ok(`IdP ${oidc.issuer}, model ${model.baseUrl}`);

		const port = await freePort();
		const base = `http://localhost:${port}`;
		const home = path.join(root, "home");
		fs.mkdirSync(home, { recursive: true });
		const env = {
			...isolatedEnv(process.env, home),
			ORBITUTOR_E2E: "1",
			DATABASE_URL,
			DATABASE_MIGRATION_URL,
			BETTER_AUTH_SECRET: "smoke-better-auth-secret-0123456789abcdef0123456789",
			BETTER_AUTH_URL: base,
			AUTH_PROVIDERS: "mock-oidc",
			MOCK_OIDC_ISSUER: oidc.issuer,
			MOCK_OIDC_CLIENT_ID: "orbitutor-e2e",
			MOCK_OIDC_CLIENT_SECRET: "orbitutor-e2e-secret",
			ORBITUTOR_KEK_V1: Buffer.from("smoke-kek-v1-0123456789abcdef012").toString("base64"),
			ORBITUTOR_KEK_ACTIVE: "1",
			ORBITUTOR_SCRATCH_DIR: path.join(root, "scratch"),
			ORBITUTOR_BLOB_DIR: path.join(root, "blobs"),
			ORBITUTOR_KILL_TIMEOUT_S: "30",
			ORBITUTOR_E2E_ALLOWED_MODEL_ORIGIN: new URL(model.baseUrl).origin,
			LH_DATA_DIR: path.join(root, "data"),
		};

		step(`Start the ${mode} server on ${base}`);
		server = await startServer(port, env);
		ok("healthz answers 200");

		const browser = new Browser(base);
		step("Signed out");
		const signInPage = await browser.request("/sign-in");
		const signInHtml = await signInPage.text();
		check(signInPage.status === 200 && signInHtml.includes('data-provider="mock-oidc"'), `/sign-in renders the mock provider button (${signInPage.status})`);
		check(signInHtml.includes('action="/api/auth/sign-in/start"') && signInHtml.includes('name="provider" value="mock-oidc"'), "the provider button is a plain form (no JS needed)");
		const gated = await browser.request("/chat/new");
		await gated.arrayBuffer();
		check(gated.status === 307 && new URL(gated.headers.get("location") ?? "", base).pathname === "/sign-in", `/chat/new without a session goes to /sign-in (${gated.status})`);

		step("Sign in through the mock IdP");
		await signIn(browser, oidc);
		const root1 = await browser.request("/");
		await root1.arrayBuffer();
		check(root1.status === 307 && new URL(root1.headers.get("location")!, base).pathname === "/chat/new", `/ redirects to /chat/new (${root1.status} ${root1.headers.get("location")})`);
		const newChat = await browser.request("/chat/new");
		const newChatHtml = await newChat.text();
		check(newChat.status === 200, `/chat/new renders (${newChat.status})`);
		if (newChat.status !== 200) console.log(newChatHtml.slice(0, 2000));
		// The onboarding wizard (slice L7) is a client component: report what the server HTML shows.
		ok(`server HTML ${newChatHtml.includes('data-testid="onboarding-wizard"') ? "includes" : "does not include"} the onboarding wizard (data-testid="onboarding-wizard")`);
		fs.writeFileSync(path.join(os.tmpdir(), "orbitutor-smoke-chat-new.html"), newChatHtml);

		step("Connect the fake model as the custom endpoint, with a key");
		const key = `sk-smoke-${Date.now().toString(16)}`;
		const cp = await browser.request("/api/custom-provider");
		await cp.arrayBuffer();
		check(cp.status === 200, `GET /api/custom-provider (${cp.status})`);
		const connect = await browser.json("/api/custom-provider", { method: "POST", headers: { "if-match": cp.headers.get("etag") ?? "" }, json: { baseUrl: model.baseUrl, authMode: "apiKey", key } });
		check(connect.status === 200, `POST /api/custom-provider (${connect.status} ${JSON.stringify(connect.body).slice(0, 300)})`);
		const slot = (id: string) => ({ model: { provider: "custom", id } });
		const slots = await browser.json("/api/settings/models", { method: "PUT", json: { strong: slot("fake-strong"), cheap: slot("fake-cheap"), vision: slot("fake-cheap") } });
		check(slots.status === 200, `PUT /api/settings/models (${slots.status} ${JSON.stringify(slots.body).slice(0, 300)})`);

		const configured = await browser.request("/chat/new");
		const configuredHtml = await configured.text();
		check(configured.status === 200 && !configuredHtml.includes('data-testid="onboarding-wizard"'), "with the slots filled, /chat/new renders without the onboarding wizard");

		step("Server runtime: native bindings, the Photon worker and the Core plugins");
		const rc = await browser.json<{ resvg?: { bytes: number }; photonWorker?: { width: number; wasResized: boolean } | null; plugins?: { id: string; backend: string }[] }>("/api/runtime-check");
		check(rc.status === 200 && (rc.body.resvg?.bytes ?? 0) > 0, `resvg renders (${rc.status})`);
		check(rc.body.photonWorker?.wasResized && rc.body.photonWorker.width <= 16, `the Photon WASM worker resizes (${JSON.stringify(rc.body.photonWorker)})`);
		check((rc.body.plugins?.length ?? 0) > 0 && rc.body.plugins!.every((p) => p.backend === "activatable"), `every Core plugin backend loads (${rc.body.plugins?.map((p) => `${p.id}:${p.backend}`).join(", ")})`);

		step("Send a message and read the streamed reply");
		const chat = await browser.json<{ id: string }>("/api/chats", { method: "POST", json: { title: "Smoke chat" } });
		check(chat.status === 200 && chat.body.id, `POST /api/chats (${chat.status})`);
		const chatId = chat.body.id;
		// Warm the stream route first: a cold `next dev` compile can outlast the
		// whole turn, and a late attach only gets the settled terminal.
		const warm = await browser.request(`/api/chats/${chatId}/stream`);
		await warm.text();
		ok(`stream route warm (${warm.status})`);
		const post = await browser.json("/api/chat", { method: "POST", json: { chatId, input: { type: "text", text: "Teach me vectors" } } });
		check(post.status === 200, `POST /api/chat (${post.status} ${JSON.stringify(post.body).slice(0, 300)})`);
		const turn = await readTurn(await browser.request(`/api/chats/${chatId}/stream`));
		check(turn.done && turn.text.includes(REPLY) && turn.updates > 1, `the reply streams to [DONE] (${turn.frames} frames, ${turn.updates} partial updates, text: ${JSON.stringify(turn.text.slice(0, 80))})`);
		check(model.requests.some((r) => r.role === "prober" || r.role === "teacher"), "the fake model served the turn (the first turn of a chat is the prober)");

		step("Reload: history from memory");
		const reloaded = await browser.request(`/chat/${chatId}`);
		const reloadedHtml = await reloaded.text();
		check(reloaded.status === 200 && reloadedHtml.includes("Teach me vectors") && reloadedHtml.includes("fake tutor"), `/chat/${chatId} shows the message and the reply (${reloaded.status})`);

		step("Restart the server (SIGTERM drain), then reload: history from Postgres");
		const session = await browser.json<{ user?: { id?: string } }>("/api/auth/get-session");
		const userId = session.body.user?.id;
		check(userId, "the session names the user");
		const leaseLive = async () => {
			const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 1 });
			try { return (await pool.query<{ live: boolean }>("SELECT live FROM lease_lookup($1)", [userId])).rows[0]?.live ?? false; }
			finally { await pool.end(); }
		};
		check(await leaseLive(), "this server holds the user's lease");
		const code = await server.stop(60_000);
		ok(`server stopped (exit ${code})`);
		check(!server.log().includes("NEXT_MANUAL_SIG_HANDLE is not 1"), "the drain was installed with NEXT_MANUAL_SIG_HANDLE=1");
		check(!(await leaseLive()), "the drain released the lease at once (no TTL wait)");
		server = await startServer(port, env);
		ok("server is back");
		const api = await browser.json<{ messages?: unknown[] }>(`/api/chats/${chatId}`);
		check(api.status === 200 && JSON.stringify(api.body).includes("fake tutor"), `GET /api/chats/${chatId} after restart has the reply (${api.status})`);
		const after = await browser.request(`/chat/${chatId}`);
		const afterHtml = await after.text();
		check(after.status === 200 && afterHtml.includes("Teach me vectors") && afterHtml.includes("fake tutor"), `/chat/${chatId} after restart shows the history (${after.status})`);
		const list = await browser.json<{ id: string }[] | { chats: { id: string }[] }>("/api/chats");
		check(list.status === 200 && JSON.stringify(list.body).includes(chatId), "the chat is in the sidebar list after restart");

		if (mode === "start" && fs.existsSync(standaloneServer(".next"))) {
			step("The normal production build refuses the mock sign-in (same environment, ORBITUTOR_E2E=1)");
			const port2 = await freePort();
			let refused: string;
			try {
				const normal = await startServer(port2, { ...env, BETTER_AUTH_URL: `http://localhost:${port2}` }, "refuse");
				try {
					const page = await fetch(`http://localhost:${port2}/sign-in`);
					const html = await page.text();
					const start = await fetch(`http://localhost:${port2}/api/auth/sign-in/start`, { method: "POST", redirect: "manual", headers: { origin: `http://localhost:${port2}`, "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" }, body: "provider=mock-oidc&callbackURL=%2Fchat%2Fnew" });
					await start.arrayBuffer();
					refused = !html.includes('data-provider="mock-oidc"') && !(start.headers.get("location") ?? "").startsWith(oidc.issuer) ? `served, without the mock provider (/sign-in ${page.status}, start ${start.status})` : "";
				} finally {
					await normal.stop(30_000);
				}
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				refused = /mock-oidc/.test(message) ? "refused to start: AUTH_PROVIDERS names the test-only mock-oidc provider" : "";
				if (!refused) throw error;
			}
			check(refused, `the normal build refuses the mock sign-in: ${refused}`);
		}

		check(tracked() === before, "no tracked file changed while the servers ran");

		console.log("\nSMOKE PASSED");
	} catch (error) {
		failed = true;
		console.error(`\nSMOKE FAILED: ${error instanceof Error ? error.message : String(error)}`);
		if (server) console.error(`\n--- server log (tail) ---\n${server.log().slice(-8000)}`);
	} finally {
		if (server) await server.stop(30_000).catch(() => undefined);
		for (const cleanup of cleanups.reverse()) {
			try { await cleanup(); } catch (error) { console.error("cleanup failed:", error); }
		}
		fs.rmSync(root, { recursive: true, force: true });
	}
	process.exit(failed ? 1 : 0);
}

void main();
