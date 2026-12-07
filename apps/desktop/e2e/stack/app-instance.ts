/**
 * One hosted OrbiTutor instance (`ORBITUTOR_HOSTED=1`) as a child process,
 * standing in for a Fly machine.
 *
 * Mode `dev` (default) runs `next dev`: the mock-oidc provider exists only
 * when NODE_ENV !== "production" (PLAN, WS1), so a production build cannot
 * sign in through the mock IdP. Two `next dev` processes need two dist dirs
 * (contracts.ts: ORBITUTOR_NEXT_DIST_DIR). Mode `start` runs `next start`
 * on an existing build, for the "mock-oidc disabled in prod build" check.
 *
 * The env starts from the integration helper's isolatedEnv (no parent keys,
 * temp HOME), then adds the hosted variables.
 *
 * `next dev` with a custom distDir rewrites the tracked tsconfig.json and
 * next-env.d.ts at startup (it adds `<distDir>/types` paths). The instance
 * snapshots both before the first start and puts the bytes back as soon as
 * the server is up, after every stop or kill, and when the process exits,
 * so an e2e run never leaves the tree dirty.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { sync as syncSharedPublic } from "@orbitutor/ui/sync-public";
import { isolatedEnv } from "../../tests/helpers/next-dev-server.ts";
import { HEALTHZ } from "../contracts.ts";

const APP_ROOT = path.resolve(import.meta.dirname, "..", "..");
const NEXT_BIN = createRequire(import.meta.url).resolve("next/dist/bin/next");

/** Tracked files `next dev` rewrites for a non-default distDir. */
export const NEXT_REWRITTEN_FILES = ["tsconfig.json", "next-env.d.ts"].map((f) => path.join(APP_ROOT, f));
let pristine: Map<string, Buffer | null> | undefined;

function snapshotTrackedFiles() {
	if (pristine) return;
	pristine = new Map(NEXT_REWRITTEN_FILES.map((f) => [f, fs.existsSync(f) ? fs.readFileSync(f) : null]));
	process.once("exit", restoreTrackedFiles);
}

/** Put tsconfig.json and next-env.d.ts back to their bytes before the first
 * instance started. Writes only when they differ. */
export function restoreTrackedFiles() {
	if (!pristine) return;
	for (const [file, bytes] of pristine) {
		const now = fs.existsSync(file) ? fs.readFileSync(file) : null;
		if (bytes === null) {
			if (now !== null) fs.rmSync(file, { force: true });
		} else if (now === null || !now.equals(bytes)) fs.writeFileSync(file, bytes);
	}
}

export type AppMode = "dev" | "start";

export interface AppInstanceOptions {
	id: string;
	port: number;
	home: string;
	env: Record<string, string>;
	mode?: AppMode;
	bootTimeoutMs?: number;
}

export interface AppInstance {
	id: string;
	port: number;
	url: string;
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
		running: () => !exited,
		log: () => output,
		async start() {
			if (!exited) return;
			snapshotTrackedFiles();
			fs.mkdirSync(options.home, { recursive: true });
			// The shared static files (packages/ui/public); `npm run dev` copies them too.
			syncSharedPublic(APP_ROOT);
			const mode = options.mode ?? "dev";
			const args = [NEXT_BIN, mode, "--hostname", "127.0.0.1", "--port", String(options.port)];
			output += `\n--- start ${options.id} (${mode}) ---\n`;
			exited = false;
			child = spawn(process.execPath, args, {
				cwd: APP_ROOT,
				env: { ...isolatedEnv(process.env, options.home), ...options.env } as unknown as NodeJS.ProcessEnv,
				stdio: ["ignore", "pipe", "pipe"],
				detached: true,
			});
			child.stdout?.on("data", (b: Buffer) => (output += b.toString()));
			child.stderr?.on("data", (b: Buffer) => (output += b.toString()));
			child.on("exit", () => (exited = true));

			const deadline = Date.now() + (options.bootTimeoutMs ?? 180_000);
			while (Date.now() < deadline) {
				if (exited) {
					restoreTrackedFiles();
					throw new Error(`instance ${options.id} exited before ready.\n${output.slice(-4000)}`);
				}
				try {
					const res = await fetch(`${url}${HEALTHZ}`, { signal: AbortSignal.timeout(60_000) });
					await res.arrayBuffer();
					if (res.status === 200) {
						restoreTrackedFiles();
						return;
					}
				} catch {
					/* not listening yet */
				}
				await new Promise((r) => setTimeout(r, 500));
			}
			await this.kill();
			throw new Error(`instance ${options.id} not ready in time (GET ${HEALTHZ}).\n${output.slice(-4000)}`);
		},
		async kill() {
			signal("SIGKILL");
			await waitGone(10_000);
			restoreTrackedFiles();
		},
		async stop(graceMs = 30_000) {
			signal("SIGTERM");
			if (!(await waitGone(graceMs))) {
				signal("SIGKILL");
				await waitGone(10_000);
			}
			restoreTrackedFiles();
		},
	};
}
