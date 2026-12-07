/**
 * Web app spike smoke (WS20): apps/web serving @orbitutor/server routes and
 * an @orbitutor/ui page, over HTTP.
 *
 *   tsx scripts/smoke.ts --mode dev    `next dev` in apps/web
 *   tsx scripts/smoke.ts --mode start  the standalone build in .next (real production build)
 *   tsx scripts/smoke.ts --mode e2e    TWO instances of the e2e build in .next-e2e at once
 *
 * Checks that no tracked file changed while the servers ran. Stops every
 * process it started.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const WEB = path.resolve(import.meta.dirname, "..");
const REPO = path.resolve(WEB, "..", "..");
const NEXT_BIN = path.join(REPO, "node_modules", "next", "dist", "bin", "next");
const mode = (process.argv[process.argv.indexOf("--mode") + 1] ?? "dev") as "dev" | "start" | "e2e";

function check(condition: unknown, text: string): asserts condition {
	if (!condition) throw new Error(`FAILED: ${text}`);
	console.log(`  ✓ ${text}`);
}

const freePort = () => new Promise<number>((resolve, reject) => {
	const s = net.createServer();
	s.on("error", reject);
	s.listen(0, "127.0.0.1", () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)); });
});

const tracked = () => execFileSync("git", ["status", "--porcelain", "--", "apps", "packages", "package.json", "package-lock.json"], { cwd: REPO, encoding: "utf8" });

interface Server { name: string; base: string; child: ChildProcess; log: () => string; stop(): Promise<void> }

async function startServer(name: string, env: Record<string, string>): Promise<Server> {
	const port = await freePort();
	const distDir = mode === "e2e" ? ".next-e2e" : ".next";
	const standalone = path.join(WEB, distDir, "standalone", "apps", "web", "server.js");
	const args: string[] = mode === "dev" ? [NEXT_BIN, "dev", "--hostname", "localhost", "--port", String(port)] : [standalone];
	const cwd = mode === "dev" ? WEB : path.dirname(standalone);
	let output = "";
	const child = spawn(process.execPath, args, {
		cwd,
		env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", NEXT_TELEMETRY_DISABLED: "1", PORT: String(port), HOSTNAME: "localhost", ...env } as unknown as NodeJS.ProcessEnv,
		stdio: ["ignore", "pipe", "pipe"],
		detached: true,
	});
	child.stdout!.on("data", (b: Buffer) => (output += b.toString()));
	child.stderr!.on("data", (b: Buffer) => (output += b.toString()));
	let exited: number | null | undefined;
	child.on("exit", (code) => (exited = code));
	const alive = () => { try { process.kill(-child.pid!, 0); return true; } catch { return false; } };
	const server: Server = {
		name, base: `http://localhost:${port}`, child, log: () => output,
		async stop() {
			try { process.kill(-child.pid!, "SIGTERM"); } catch { /* gone */ }
			const deadline = Date.now() + 20_000;
			while (Date.now() < deadline && alive()) await new Promise((r) => setTimeout(r, 100));
			if (alive()) try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ }
		},
	};
	const deadline = Date.now() + 240_000;
	while (Date.now() < deadline) {
		if (exited !== undefined) throw new Error(`${name} exited (${exited}):\n${output.slice(-5000)}`);
		try {
			const res = await fetch(`${server.base}/api/healthz`);
			await res.arrayBuffer();
			if (res.status === 200) return server;
		} catch { /* not up */ }
		await new Promise((r) => setTimeout(r, 300));
	}
	await server.stop();
	throw new Error(`${name} not ready:\n${output.slice(-5000)}`);
}

async function exercise(server: Server, user: string, other: string | undefined) {
	console.log(`\n▶ ${server.name} ${server.base} (${user})`);
	const base = server.base;
	const as = (u: string | undefined, init: RequestInit = {}) => ({
		...init,
		redirect: "manual" as const,
		headers: { ...(u ? { cookie: `orbitutor_spike_user=${u}` } : {}), ...(init.method && init.method !== "GET" ? { origin: base, "content-type": "application/json" } : {}), ...(init.headers as Record<string, string> | undefined) },
	});

	const unsigned = await fetch(`${base}/api/chats`, as(undefined));
	check(unsigned.status === 401, `GET /api/chats without a user → 401 (${unsigned.status})`);
	const page0 = await fetch(`${base}/`, as(undefined));
	check(page0.status === 307 && page0.headers.get("location")?.endsWith("/sign-in"), `/ without a user → /sign-in (${page0.status})`);

	const mode_ = (await (await fetch(`${base}/api/spike/auth-mode`)).json()) as { testSignIn: boolean; nodeEnv: string; e2eBuild: boolean };
	const signIn = await fetch(`${base}/api/spike/sign-in`, as(undefined, { method: "POST", body: JSON.stringify({ user }) }));
	await signIn.arrayBuffer();
	if (mode === "start") {
		check(!mode_.testSignIn && signIn.status === 404, `real production build refuses the test sign-in even with ORBITUTOR_E2E=1 (${JSON.stringify(mode_)}, ${signIn.status})`);
	} else {
		check(mode_.testSignIn && signIn.status === 200 && signIn.headers.get("set-cookie")?.includes(user), `test sign-in allowed in ${mode} (${JSON.stringify(mode_)}, ${signIn.status})`);
	}

	const csrf = await fetch(`${base}/api/chats`, as(user, { method: "POST", body: "{}", headers: { origin: "https://evil.example" } }));
	check(csrf.status === 403, `cross-origin POST /api/chats → 403 from proxy.ts (${csrf.status})`);
	const created = await fetch(`${base}/api/chats`, as(user, { method: "POST", body: JSON.stringify({ title: `Vectors for ${user}` }) }));
	const chat = (await created.json()) as { id: string };
	check(created.status === 200 && chat.id, `POST /api/chats (shared handler, mounted) → ${created.status}`);
	const list = (await (await fetch(`${base}/api/chats`, as(user))).json()) as { chats: { id: string; title: string }[] };
	check(list.chats.length === 1 && list.chats[0]!.id === chat.id, `GET /api/chats lists only ${user}'s chat (${list.chats.length})`);
	if (other) {
		const theirs = (await (await fetch(`${base}/api/chats`, as(other))).json()) as { chats: unknown[] };
		check(theirs.chats.length === 0, `${other} sees none of ${user}'s chats (per-user data-root seam installed by instrumentation.ts)`);
		const foreign = await fetch(`${base}/api/chats/${chat.id}/stream`, as(other));
		check(foreign.status === 404, `${other} gets 404 for ${user}'s stream (${foreign.status})`);
	}

	const stream = await fetch(`${base}/api/chats/${chat.id}/stream`, as(user));
	const sse = await stream.text();
	check(stream.headers.get("content-type")?.includes("text/event-stream") && sse.includes(chat.id) && sse.trimEnd().endsWith("data: [DONE]"), `GET /api/chats/[id]/stream streams SSE to [DONE] (${sse.split("\n\n").length - 1} frames)`);

	const page = await fetch(`${base}/`, as(user));
	const html = await page.text();
	check(page.status === 200 && html.includes('data-testid="chat-list-page"') && html.includes('data-app="web"') && html.includes(`Vectors for ${user}`), `/ renders the @orbitutor/ui page body inside the shared providers, with server data (${page.status})`);
	const cssHref = [...html.matchAll(/href="(\/_next\/static\/[^"]+\.css)"/g)].map((m) => m[1]!);
	const css = (await Promise.all(cssHref.map(async (h) => (await fetch(`${base}${h}`)).text()))).join("\n");
	check(css.includes("bg-slate-100") && css.includes("bg-primary"), `Tailwind generated the classes used in packages/ui (${cssHref.length} sheet(s), ${css.length} bytes)`);

	const rc = await fetch(`${base}/api/runtime-check`, as(user));
	const runtime = (await rc.json()) as { cwd: string; serverRoot: string; resvg: { bytes: number }; photonWorker: { width: number; height: number; wasResized: boolean } | null; plugins: { id: string; backend: string }[] };
	check(rc.status === 200 && runtime.resvg.bytes > 0, `resvg native binding renders from packages/server (${runtime.resvg?.bytes} bytes)`);
	check(runtime.photonWorker?.wasResized && runtime.photonWorker.width <= 16, `Photon WASM worker resolved from the package, not the cwd (${JSON.stringify(runtime.photonWorker)})`);
	check(runtime.plugins.length === 4 && runtime.plugins.every((p) => p.backend === "activatable"), `plugin-loader sidecar loads every Core plugin backend (${runtime.plugins.map((p) => `${p.id}:${p.backend}`).join(", ")})`);
	console.log(`    cwd=${runtime.cwd}\n    serverRoot=${runtime.serverRoot}`);
}

async function main() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "orbitutor-web-spike-"));
	const before = tracked();
	const servers: Server[] = [];
	let failed = false;
	try {
		const count = mode === "e2e" ? 2 : 1;
		for (let i = 0; i < count; i++) {
			servers.push(await startServer(`web-${mode}-${i}`, {
				...(mode === "dev" ? {} : { NODE_ENV: "production" }),
				ORBITUTOR_E2E: "1",
				LH_DATA_DIR: path.join(root, `data-${i}`),
			}));
		}
		for (const [i, s] of servers.entries()) await exercise(s, i === 0 ? "alice" : "bob", i === 0 ? "bob" : "alice");
		const after = tracked();
		check(after === before, `no tracked file changed while ${count} server(s) ran${after === before ? "" : `:\n${after}`}`);
		console.log("\nSPIKE SMOKE PASSED");
	} catch (error) {
		failed = true;
		console.error(`\nSPIKE SMOKE FAILED: ${error instanceof Error ? error.message : String(error)}`);
		for (const s of servers) console.error(`\n--- ${s.name} log (tail) ---\n${s.log().slice(-6000)}`);
	} finally {
		for (const s of servers) await s.stop().catch(() => undefined);
		fs.rmSync(root, { recursive: true, force: true });
	}
	process.exit(failed ? 1 : 0);
}

void main();
