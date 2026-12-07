/**
 * `npm run dev:web` (root) or `npm run local -w @orbitutor/web`: the web app
 * on this machine in one command. Ctrl-C stops everything it started.
 *
 * 1. Writes apps/web/.env.local on first run (from .env.example, with fresh
 *    secrets and data folders under .hosted-dev/), and fills any required
 *    value that is still empty. It never changes a value you set.
 * 2. Starts the throwaway Postgres (scripts/db.mjs) and applies migrations.
 * 3. Sign-in: real Google when GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are
 *    set; otherwise the mock provider from `dev-idp`, which signs every
 *    login in as dev@orbitutor.test. The shell wins over .env.local.
 * 4. Runs `npm run dev`'s steps and starts the server, waits for
 *    /api/healthz, opens the browser (--no-open to skip). Ctrl-C lets the
 *    server drain for up to 10 s, then kills it; a second Ctrl-C kills it now.
 *
 * Provider keys and proxy variables in the shell are left out of the
 * server's environment: the web app refuses to start with them
 * (server/secrets.ts). PORT picks another port (default 3000).
 * The data stays in .hosted-dev/ between runs; delete it to start over.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { AUTH_PROVIDER_ENV_VARS } from "@orbitutor/core/auth-keys";
import {
	MOCK_CLIENT_ID,
	MOCK_CLIENT_SECRET,
	startMockOidc,
	type MockOidc,
} from "../tests/helpers/e2e-stack.ts";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEV_DIR = path.join(APP, ".hosted-dev");
const ENV_FILE = path.join(APP, ".env.local");
const EXAMPLE_FILE = path.join(APP, ".env.example");
// The env file before it was merged into .env.local (see ensureEnvFile).
const LEGACY_ENV_FILE = path.join(APP, ".env.hosted.local");
const PORT = Number(process.env.PORT ?? 3000);
const IDP_PORT = Number(process.env.DEV_IDP_PORT ?? 54330);
const DEV_EMAIL = process.env.DEV_USER_EMAIL ?? "dev@orbitutor.test";
const BOOT_TIMEOUT_MS = 240_000;
const STOP_GRACE_MS = 10_000;
// Same list as server/secrets.ts (HOSTED_FORBIDDEN_PROXY_ENV_VARS), which this
// script does not import so it stays free of the server's module graph.
const PROXY_ENV_VARS = [
	"HTTP_PROXY",
	"HTTPS_PROXY",
	"ALL_PROXY",
	"http_proxy",
	"https_proxy",
	"all_proxy",
];

const say = (text: string) => console.log(`\x1b[1m[web]\x1b[0m ${text}`);
const secret = () => randomBytes(32).toString("base64");

/** Set NAME=value in env-file text: replace its line, or append one. */
function setValue(text: string, name: string, value: string): string {
	const line = new RegExp(`^${name}=.*$`, "m");
	const entry = `${name}=${value}`;
	return line.test(text) ? text.replace(line, () => entry) : `${text.trimEnd()}\n${entry}\n`;
}

/**
 * Create or complete apps/web/.env.local, the web app's one env file
 * (git-ignored; Next loads it too). The first run copies .env.example; every
 * run fills required values that are still empty. A value you set is never
 * changed. An older .env.hosted.local is merged in (its values, then this
 * file's non-empty ones on top) and removed, keeping its secrets: a new
 * ORBITUTOR_KEK_V1 would make the keys saved in the dev database unreadable.
 */
function ensureEnvFile(): Record<string, string> {
	const exists = fs.existsSync(ENV_FILE);
	const legacy = fs.existsSync(LEGACY_ENV_FILE);
	let text = fs.readFileSync(legacy ? LEGACY_ENV_FILE : exists ? ENV_FILE : EXAMPLE_FILE, "utf8");
	if (legacy && exists) {
		for (const [name, value] of Object.entries(parseEnv(fs.readFileSync(ENV_FILE, "utf8")))) {
			if (value) text = setValue(text, name, value);
		}
	}
	const defaults: Record<string, () => string> = {
		BETTER_AUTH_SECRET: secret,
		ORBITUTOR_KEK_V1: secret,
		ORBITUTOR_KEK_ACTIVE: () => "1",
		ORBITUTOR_SCRATCH_DIR: () => path.join(DEV_DIR, "scratch"),
		LH_DATA_DIR: () => path.join(DEV_DIR, "data"),
	};
	const filled: string[] = [];
	for (const [name, value] of Object.entries(defaults)) {
		if (parseEnv(text)[name]) continue;
		text = setValue(text, name, value());
		filled.push(name);
	}
	if (!exists || legacy || filled.length > 0) {
		fs.writeFileSync(ENV_FILE, text);
		fs.chmodSync(ENV_FILE, 0o600); // it holds secrets
		if (legacy) fs.rmSync(LEGACY_ENV_FILE);
		say(
			legacy
				? "merged .env.hosted.local into apps/web/.env.local (one env file now)"
				: !exists
					? "created apps/web/.env.local from .env.example with fresh secrets"
					: `filled ${filled.join(", ")} in apps/web/.env.local`,
		);
	}
	return parseEnv(text) as Record<string, string>;
}

function portFree(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const server = net.createServer();
		server.once("error", () => resolve(false));
		server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
	});
}

async function waitHealthy(url: string, server: { exited: boolean }) {
	const deadline = Date.now() + BOOT_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (server.exited) throw new Error("the server exited during startup (see its output above)");
		const ok = await fetch(url)
			.then((response) => response.ok)
			.catch(() => false);
		if (ok) return;
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	throw new Error(`the server did not answer ${url} within ${BOOT_TIMEOUT_MS / 1000} s`);
}

const db = (command: "start" | "stop") =>
	execFileSync(process.execPath, [path.join(APP, "scripts", "db.mjs"), command], {
		cwd: APP,
		stdio: ["ignore", "ignore", "inherit"],
	});

let idp: MockOidc | undefined;
let child: ChildProcess | undefined;
let dbStarted = false;
let stopping = false;
let failed = false;
async function cleanup() {
	await idp?.stop().catch(() => {});
	if (dbStarted) {
		try {
			db("stop");
		} catch {}
	}
}

/** Signal the server's whole process group (it runs detached: see main). */
function signalServer(signal: NodeJS.Signals) {
	if (child?.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
	try {
		process.kill(-child.pid, signal);
	} catch {}
}

/** First Ctrl-C: let the server drain, killing it after STOP_GRACE_MS. Second: kill now. */
let stoppedAt = 0;
function stop() {
	// One Ctrl-C can arrive twice (from the terminal and relayed by tsx).
	if (stopping) return void (Date.now() - stoppedAt > 1000 && signalServer("SIGKILL"));
	stopping = true;
	stoppedAt = Date.now();
	say("stopping… (Ctrl-C again to force)");
	signalServer("SIGTERM");
	setTimeout(() => signalServer("SIGKILL"), STOP_GRACE_MS).unref();
}

async function main() {
	if (!(await portFree(PORT)))
		throw new Error(
			`port ${PORT} is in use (often the desktop's dev server). Stop it, or run with PORT=<another port>.`,
		);
	const file = ensureEnvFile();
	const base = `http://localhost:${PORT}`;

	const env: NodeJS.ProcessEnv = {
		...file,
		...process.env,
		PORT: String(PORT),
		BETTER_AUTH_URL: base,
	};
	const stripped = [...AUTH_PROVIDER_ENV_VARS, ...PROXY_ENV_VARS].filter(
		(name) => env[name] !== undefined,
	);
	for (const name of stripped) delete env[name];
	if (stripped.length > 0)
		say(
			`left ${stripped.join(", ")} out of the server's environment (the web app keeps keys per user)`,
		);

	say("starting Postgres");
	db("start");
	dbStarted = true;
	execFileSync(process.execPath, [path.join(APP, "scripts", "migrate.mjs")], {
		cwd: APP,
		env,
		stdio: ["ignore", "ignore", "inherit"],
	});

	const google = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
	if (google) {
		env.AUTH_PROVIDERS = "google";
	} else {
		if (!(await portFree(IDP_PORT)))
			throw new Error(
				`port ${IDP_PORT} (the mock sign-in) is in use. Stop what holds it, or set DEV_IDP_PORT.`,
			);
		idp = await startMockOidc({
			users: [
				{ sub: `dev-${DEV_EMAIL}`, email: DEV_EMAIL, name: "Dev User", email_verified: true },
			],
			host: "127.0.0.1",
			port: IDP_PORT,
		});
		Object.assign(env, {
			ORBITUTOR_E2E: "1",
			AUTH_PROVIDERS: "mock-oidc",
			MOCK_OIDC_ISSUER: idp.issuer,
			MOCK_OIDC_CLIENT_ID: MOCK_CLIENT_ID,
			MOCK_OIDC_CLIENT_SECRET: MOCK_CLIENT_SECRET,
		});
	}

	say(`starting the server on ${base} (the first start compiles for a minute)`);
	const server = { exited: false };
	// `npm run dev`'s steps, with the server started directly: in its own
	// process group, so a stop reaches next dev and its workers, not just npm.
	for (const script of [
		["../../packages/ui/scripts/sync-public.mjs", "."],
		["../../packages/server/scripts/build-core-plugins.mjs", "--app", "."],
	]) {
		execFileSync(process.execPath, script, {
			cwd: APP,
			env,
			stdio: ["ignore", "ignore", "inherit"],
		});
	}
	child = spawn(process.execPath, [path.join(APP, "scripts", "dev.mjs")], {
		cwd: APP,
		env,
		stdio: "inherit",
		detached: true,
	});
	process.on("SIGINT", stop);
	process.on("SIGTERM", stop);
	child.on("exit", (code) => {
		server.exited = true;
		void cleanup().finally(() => process.exit(failed ? 1 : stopping ? 0 : (code ?? 1)));
	});

	await waitHealthy(`${base}/api/healthz`, server);
	console.log(`
\x1b[1m\x1b[32m  OrbiTutor web is running: ${base}\x1b[0m
  Sign-in: ${google ? `Google (redirect URI ${base}/api/auth/callback/google)` : `mock, every login is ${DEV_EMAIL}. For Google, set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in apps/web/.env.local`}
  Stop:    Ctrl-C
`);
	if (!process.argv.includes("--no-open") && process.platform === "darwin")
		spawn("open", [base], { stdio: "ignore", detached: true }).unref();
}

main().catch(async (error: unknown) => {
	console.error(`\x1b[31m[web] ${error instanceof Error ? error.message : String(error)}\x1b[0m`);
	failed = true;
	// A running server stops first; its exit handler then cleans up.
	if (child && child.exitCode === null && child.signalCode === null) return stop();
	await cleanup();
	process.exit(1);
});
