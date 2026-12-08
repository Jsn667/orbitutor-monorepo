/**
 * The local e2e stack, without Docker:
 *
 *   browser / fetch ──> replay router (Fly stand-in) ──> instance A | B | … (standalone servers of
 *                                                          │  ONE `build:e2e` build, own port and dirs)
 *                                                          │  ├─ BYOK endpoint: scripted fake model
 *                                                          │  └─ model catalog refresh: fake pi.dev
 *                                                          ├─ throwaway Postgres (initdb, temp dir),
 *                                                          │  migrated by apps/web's `migrate` script
 *                                                          └─ mock OIDC (oauth2-mock-server)
 *
 * The build comes first (`npm run e2e -w @orbitutor/web` runs build:e2e);
 * the stack never builds, it refuses to start apps without the build.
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
import { startFakeModelCatalog, type FakeModelCatalog } from "./fake-model-catalog.ts";
import { createAppInstance, REPO_ROOT, type AppBuild, type AppInstance } from "./app-instance.ts";
import { startMockOidc, type MockOidc, type MockUser } from "../../dev/mock-oidc.ts";
import { freePort } from "./ports.ts";
import { createAppDatabase, startPostgres, type PgCluster } from "./postgres.ts";
import { startReplayRouter, type ReplayRouter } from "./replay-router.ts";
import { missing } from "../lib/product-gates.ts";

export const MACHINE_IDS = ["e2e-machine-a", "e2e-machine-b"] as const;

/** Machine ids for `count` instances: MACHINE_IDS first, then e2e-machine-c, -d, … */
export function machineIds(count: number): string[] {
	return Array.from({ length: count }, (_, i) => MACHINE_IDS[i] ?? `e2e-machine-${String.fromCharCode(97 + i)}`);
}

export interface StackOptions {
	/** Start the app instances (needs the product streams and the build). */
	apps?: boolean;
	/** How many instances (default 2, MACHINE_IDS). */
	instances?: number;
	/** Which build the instances run (default "e2e"). */
	build?: AppBuild;
	users?: MockUser[];
	script?: FakeScript;
}

export interface Stack {
	pg: PgCluster;
	databaseUrl: string;
	migrationUrl: string;
	oidc: MockOidc;
	model: FakeProvider;
	/** The fake pi.dev the instances' model catalog refresh fetches. */
	catalog: FakeModelCatalog;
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
		const child = spawn(cmd!, args, { cwd: REPO_ROOT, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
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
		const catalog = await startFakeModelCatalog();
		stops.push(() => catalog.close());
		const router = await startReplayRouter();
		stops.push(() => router.close());

		const instances: AppInstance[] = [];
		if (options.apps) {
			const extra = process.env.E2E_EXTRA_ENV ? (JSON.parse(process.env.E2E_EXTRA_ENV) as Record<string, string>) : {};
			// The migration runner arrives with the hosted code (gate WS0); the
			// spike app has no database to migrate.
			if (!missing("WS0").length) await runMigrations({ DATABASE_MIGRATION_URL: migrationUrl, DATABASE_URL: databaseUrl });
			for (const id of machineIds(options.instances ?? MACHINE_IDS.length)) {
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
					modelCatalogOrigin: catalog.origin,
				});
				instances.push(createAppInstance({ id, port: await freePort(), home, env: { ...env, ...extra }, build: options.build }));
			}
			router.setTargets(instances.map((i) => ({ id: i.id, port: i.port })));
			stops.push(async () => {
				await Promise.all(instances.map((i) => i.stop(10_000)));
			});
			// Production servers boot in about a second: start them together.
			await Promise.all(instances.map((i) => i.start()));
		}

		return {
			pg,
			databaseUrl,
			migrationUrl,
			oidc,
			model,
			catalog,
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
