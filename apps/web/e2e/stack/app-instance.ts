/**
 * One web app instance as a child process, standing in for a Fly machine.
 *
 * Every instance runs the standalone server of ONE production build (Next
 * `output: "standalone"`), never `next dev`:
 *
 *   build "e2e"        `npm run build:e2e -w @orbitutor/web` → .next-e2e. The
 *                      build bakes ORBITUTOR_E2E_BUILD=1 in, so the test
 *                      sign-in (mock-oidc) works with ORBITUTOR_E2E=1.
 *   build "production" `npm run build -w @orbitutor/web` → .next, the build
 *                      that ships. It must refuse mock-oidc whatever the env.
 *
 * N instances share the build's files read-only and differ only in their
 * port, env (FLY_MACHINE_ID, data, scratch and blob dirs) and HOME. A
 * standalone server writes nothing outside its build folder (git-ignored)
 * and the dirs in its env, so no instance can change a tracked file; the
 * harness self-test `harness/instances.spec.ts` checks that with
 * `git status --porcelain`.
 *
 * The env starts from isolatedEnv (no parent keys, temp HOME), then adds the
 * hosted variables.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { HEALTHZ } from "../contracts.ts";
import { isolatedEnv } from "./ports.ts";

export const WEB_ROOT = path.resolve(import.meta.dirname, "..", "..");
export const REPO_ROOT = path.resolve(WEB_ROOT, "..", "..");

export type AppBuild = "e2e" | "production";

/** The build output folder of each build (apps/web/package.json scripts). */
export const DIST_DIR: Record<AppBuild, string> = { e2e: ".next-e2e", production: ".next" };

/** The command that makes each build, run from the repo root. */
export const BUILD_COMMAND: Record<AppBuild, readonly string[]> = {
	e2e: ["npm", "run", "build:e2e", "-w", "@orbitutor/web"],
	production: ["npm", "run", "build", "-w", "@orbitutor/web"],
};

/** The standalone server of a build (the monorepo layout nests the app). */
export function serverEntry(build: AppBuild): string {
	return path.join(WEB_ROOT, DIST_DIR[build], "standalone", "apps", "web", "server.js");
}

/** Throws with the command to run when the build is missing. */
export function assertBuilt(build: AppBuild): string {
	const entry = serverEntry(build);
	if (!fs.existsSync(entry)) throw new Error(`no ${build} build of the web app (${path.relative(REPO_ROOT, entry)} is missing): run \`${BUILD_COMMAND[build].join(" ")}\` first`);
	return entry;
}

/** Run a build from the repo root; rejects with the tail of its output. */
export function runBuild(build: AppBuild): Promise<void> {
	const [cmd, ...args] = BUILD_COMMAND[build];
	return new Promise((resolve, reject) => {
		let out = "";
		const child = spawn(cmd!, args, { cwd: REPO_ROOT, env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" }, stdio: ["ignore", "pipe", "pipe"] });
		child.stdout.on("data", (b: Buffer) => (out += b.toString()));
		child.stderr.on("data", (b: Buffer) => (out += b.toString()));
		child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${BUILD_COMMAND[build].join(" ")} failed (exit ${code}):\n${out.slice(-4000)}`))));
	});
}

export interface AppInstanceOptions {
	id: string;
	port: number;
	home: string;
	env: Record<string, string>;
	/** Which build to run (default "e2e"). */
	build?: AppBuild;
	bootTimeoutMs?: number;
}

export interface AppInstance {
	id: string;
	port: number;
	url: string;
	/** The build it runs and that build's standalone server. */
	build: AppBuild;
	entry: string;
	/** The hosted variables it starts with (on top of isolatedEnv). */
	env: Readonly<Record<string, string>>;
	running(): boolean;
	log(): string;
	/** Start (or restart) and wait for HEALTHZ to answer 200. */
	start(): Promise<void>;
	/** SIGKILL the whole process group: a machine crash. */
	kill(): Promise<void>;
	/** SIGTERM, wait for exit (the drain path), SIGKILL after `graceMs`. */
	stop(graceMs?: number): Promise<void>;
}

export function createAppInstance(options: AppInstanceOptions): AppInstance {
	const url = `http://127.0.0.1:${options.port}`;
	const build = options.build ?? "e2e";
	let child: ChildProcess | undefined;
	let exited = true;
	let output = "";

	const groupAlive = (pid: number) => {
		try {
			process.kill(-pid, 0);
			return true;
		} catch {
			return false;
		}
	};
	const signal = (sig: NodeJS.Signals) => {
		if (!child?.pid) return;
		try {
			process.kill(-child.pid, sig);
		} catch {
			/* already gone */
		}
	};
	const waitGone = async (timeoutMs: number) => {
		const pid = child?.pid;
		const deadline = Date.now() + timeoutMs;
		while (pid && Date.now() < deadline && (!exited || groupAlive(pid))) await new Promise((r) => setTimeout(r, 100));
		return !pid || (exited && !groupAlive(pid));
	};

	return {
		id: options.id,
		port: options.port,
		url,
		build,
		entry: serverEntry(build),
		env: options.env,
		running: () => !exited,
		log: () => output,
		async start() {
			if (!exited) return;
			const entry = assertBuilt(build);
			fs.mkdirSync(options.home, { recursive: true });
			output += `\n--- start ${options.id} (${build} build) ---\n`;
			exited = false;
			child = spawn(process.execPath, [entry], {
				cwd: path.dirname(entry),
				env: { ...isolatedEnv(process.env, options.home), NODE_ENV: "production", ...options.env, HOSTNAME: "127.0.0.1", PORT: String(options.port) } as unknown as NodeJS.ProcessEnv,
				stdio: ["ignore", "pipe", "pipe"],
				detached: true,
			});
			child.stdout?.on("data", (b: Buffer) => (output += b.toString()));
			child.stderr?.on("data", (b: Buffer) => (output += b.toString()));
			child.on("exit", () => (exited = true));

			const deadline = Date.now() + (options.bootTimeoutMs ?? 120_000);
			while (Date.now() < deadline) {
				if (exited) throw new Error(`instance ${options.id} exited before ready.\n${output.slice(-4000)}`);
				try {
					const res = await fetch(`${url}${HEALTHZ}`, { signal: AbortSignal.timeout(30_000) });
					await res.arrayBuffer();
					if (res.status === 200) return;
				} catch {
					/* not listening yet */
				}
				await new Promise((r) => setTimeout(r, 250));
			}
			await this.kill();
			throw new Error(`instance ${options.id} not ready in time (GET ${HEALTHZ}).\n${output.slice(-4000)}`);
		},
		async kill() {
			signal("SIGKILL");
			await waitGone(10_000);
		},
		async stop(graceMs = 30_000) {
			signal("SIGTERM");
			if (!(await waitGone(graceMs))) {
				signal("SIGKILL");
				await waitGone(10_000);
			}
		},
	};
}
