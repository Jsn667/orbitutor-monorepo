/**
 * The local e2e stack, without Docker:
 *
 *   browser / fetch ──> replay router (Fly stand-in) ──> instance A | instance B (ORBITUTOR_HOSTED=1)
 *                                                          │  └─ BYOK endpoint: scripted fake model
 *                                                          ├─ throwaway Postgres (initdb, temp dir)
 *                                                          └─ mock OIDC (oauth2-mock-server)
 *
 * CI note: GitHub Actions may run Postgres (and MinIO) as Docker service
 * containers instead. Point the stack at them with E2E_DATABASE_URL (a
 * superuser URL to an empty server); the launcher then skips initdb. The
 * apps, router, IdP and fake model stay Node processes in both variants.
 * Blob storage uses the filesystem driver locally (no R2_ENDPOINT); CI with
 * MinIO sets the R2_* variables through E2E_EXTRA_ENV (JSON).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startFakeProvider, type FakeProvider, type FakeScript } from "@orbitutor/server/testing/helpers/fake-openai-provider.ts";
import { hostedEnv, MIGRATE_COMMAND, PG_ROLES } from "../contracts.ts";
import { createAppInstance, type AppInstance, type AppMode } from "./app-instance.ts";
import { startMockOidc, type MockOidc, type MockUser } from "./mock-oidc.ts";
import { freePort } from "./ports.ts";
import { createAppDatabase, startPostgres, type PgCluster } from "./postgres.ts";
import { startReplayRouter, type ReplayRouter } from "./replay-router.ts";

export const MACHINE_IDS = ["e2e-machine-a", "e2e-machine-b"] as const;

export interface StackOptions {
	/** Start the two hosted instances (needs the product streams). */
	apps?: boolean;
	mode?: AppMode;
	users?: MockUser[];
	script?: FakeScript;
}

export interface Stack {
	pg: PgCluster;
	databaseUrl: string;
	migrationUrl: string;
	oidc: MockOidc;
	model: FakeProvider;
	router: ReplayRouter;
	/** The public URL (the router), the app's BETTER_AUTH_URL. */
	url: string;
	instances: AppInstance[];
	instance(id: string): AppInstance;
	root: string;
	stop(): Promise<void>;
}

const PASSWORDS = { owner: "e2e-owner-pw", app: "e2e-app-pw" };

async function externalPostgres(url: string): Promise<PgCluster> {
	const parsed = new URL(url);
	const port = Number(parsed.port || 5432);
	const { execFile } = await import("node:child_process");
	const { promisify } = await import("node:util");
	const run = promisify(execFile);
	const at = (database: string) => {
		const u = new URL(url);
		u.pathname = `/${database}`;
		return u.toString();
	};
	return {
		port,
		dataDir: "",
		superuserUrl: (database = "postgres") => at(database),
		url: (user, database, password) => `postgres://${encodeURIComponent(user)}${password ? `:${encodeURIComponent(password)}` : ""}@${parsed.hostname}:${port}/${database}`,
		async sql(query, database = "postgres") {
			const { stdout } = await run("psql", ["-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", at(database), "-c", query]);
			return stdout.trim();
		},
		async dump(database) {
			const { stdout } = await run("pg_dump", ["--no-owner", at(database)], { maxBuffer: 256 * 1024 * 1024 });
			return stdout;
		},
		async stop() {},
	};
}

function runMigrations(env: Record<string, string>): Promise<void> {
	const [cmd, ...args] = MIGRATE_COMMAND;
	return new Promise((resolve, reject) => {
		let out = "";
		const child = spawn(cmd!, args, { cwd: path.resolve(import.meta.dirname, "..", "..", "..", ".."), env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
		child.stdout.on("data", (b: Buffer) => (out += b.toString()));
		child.stderr.on("data", (b: Buffer) => (out += b.toString()));
		child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`migrations failed (${MIGRATE_COMMAND.join(" ")}, exit ${code}):\n${out.slice(-4000)}`))));
	});
}

export async function startStack(options: StackOptions = {}): Promise<Stack> {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "orbitutor-e2e-stack-"));
	const stops: Array<() => Promise<void>> = [];
	const stop = async () => {
		for (const fn of stops.reverse()) await fn().catch(() => undefined);
		fs.rmSync(root, { recursive: true, force: true });
	};
	try {
		const pg = process.env.E2E_DATABASE_URL ? await externalPostgres(process.env.E2E_DATABASE_URL) : await startPostgres();
		stops.push(() => pg.stop());
		await createAppDatabase(pg, PG_ROLES, PASSWORDS);
		const databaseUrl = pg.url(PG_ROLES.app, PG_ROLES.database, PASSWORDS.app);
		const migrationUrl = pg.url(PG_ROLES.owner, PG_ROLES.database, PASSWORDS.owner);

		const oidc = await startMockOidc({ users: options.users });
		stops.push(() => oidc.stop());
		const model = await startFakeProvider({ script: options.script });
		stops.push(() => model.close());
		const router = await startReplayRouter();
		stops.push(() => router.close());

		const instances: AppInstance[] = [];
		if (options.apps) {
			const extra = process.env.E2E_EXTRA_ENV ? (JSON.parse(process.env.E2E_EXTRA_ENV) as Record<string, string>) : {};
			await runMigrations({ DATABASE_MIGRATION_URL: migrationUrl, DATABASE_URL: databaseUrl });
			for (const id of MACHINE_IDS) {
				const home = path.join(root, id);
				const env = hostedEnv({
					machineId: id,
					databaseUrl,
					migrationUrl,
					publicUrl: router.url,
					issuer: oidc.issuer,
					scratchDir: path.join(home, "scratch"),
					dataDir: path.join(home, "data"),
					blobDir: path.join(root, "blobs"),
					modelBaseUrl: model.baseUrl,
				});
				instances.push(createAppInstance({ id, port: await freePort(), home, env: { ...env, ...extra }, mode: options.mode }));
			}
			router.setTargets(instances.map((i) => ({ id: i.id, port: i.port })));
			stops.push(async () => {
				await Promise.all(instances.map((i) => i.stop(10_000)));
			});
			// Sequential: two cold `next dev` compiles at once double the boot time.
			for (const instance of instances) await instance.start();
		}

		return {
			pg,
			databaseUrl,
			migrationUrl,
			oidc,
			model,
			router,
			url: router.url,
			instances,
			instance(id) {
				const found = instances.find((i) => i.id === id);
				if (!found) throw new Error(`no instance ${id}`);
				return found;
			},
			root,
			stop,
		};
	} catch (err) {
		await stop();
		throw err;
	}
}
