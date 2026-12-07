/**
 * A throwaway Postgres cluster for one e2e run, without Docker or a system
 * service: `initdb` into a new temp dir, `pg_ctl start` on a free loopback
 * port with Unix sockets off, and `pg_ctl stop` + delete on stop.
 *
 * Binaries: E2E_PG_BIN, else the PATH, else Homebrew's postgresql@18.
 * Isolated from WS0's `npm run hosted:db` cluster (its own dir and port).
 */
import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { freePort } from "./ports.ts";

const run = promisify(execFile);

export interface PgCluster {
	port: number;
	dataDir: string;
	/** Superuser connection URL (`postgres`, trust auth on loopback). */
	superuserUrl(database?: string): string;
	url(user: string, database: string, password?: string): string;
	/** Run SQL as the superuser through psql; returns stdout (tuples only). */
	sql(query: string, database?: string): Promise<string>;
	/** `pg_dump` of a database as plain SQL, data included. */
	dump(database: string): Promise<string>;
	stop(): Promise<void>;
}

export function pgBinDir(): string {
	const fromEnv = process.env.E2E_PG_BIN;
	if (fromEnv) return fromEnv;
	const which = spawnSync("sh", ["-c", "command -v initdb"], { encoding: "utf8" });
	const found = which.stdout.trim();
	if (which.status === 0 && found) return path.dirname(found);
	for (const dir of ["/opt/homebrew/opt/postgresql@18/bin", "/opt/homebrew/bin", "/usr/local/bin", "/usr/lib/postgresql/18/bin"]) {
		if (fs.existsSync(path.join(dir, "initdb"))) return dir;
	}
	throw new Error("initdb not found: install Postgres (brew install postgresql@18) or set E2E_PG_BIN");
}

export async function startPostgres(options: { binDir?: string } = {}): Promise<PgCluster> {
	const bin = options.binDir ?? pgBinDir();
	const exe = (name: string) => path.join(bin, name);
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "orbitutor-e2e-pg-"));
	const dataDir = path.join(root, "data");
	const logFile = path.join(root, "postgres.log");
	const port = await freePort();
	const env = { ...process.env, LC_ALL: "C", LANG: "C", PGTZ: "UTC" };

	await run(exe("initdb"), ["-D", dataDir, "-U", "postgres", "--auth=trust", "-E", "UTF8", "--no-instructions"], { env });
	const serverOptions = [`-p ${port}`, "-c listen_addresses=127.0.0.1", "-c unix_socket_directories=''", "-c fsync=off", "-c full_page_writes=off"].join(" ");
	try {
		await run(exe("pg_ctl"), ["-D", dataDir, "-l", logFile, "-o", serverOptions, "-w", "-t", "30", "start"], { env });
	} catch (err) {
		const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").slice(-2000) : "";
		fs.rmSync(root, { recursive: true, force: true });
		throw new Error(`pg_ctl start failed: ${(err as Error).message}\n${log}`);
	}

	const superuserUrl = (database = "postgres") => `postgres://postgres@127.0.0.1:${port}/${database}`;
	let stopped = false;
	return {
		port,
		dataDir,
		superuserUrl,
		url: (user, database, password) => `postgres://${encodeURIComponent(user)}${password ? `:${encodeURIComponent(password)}` : ""}@127.0.0.1:${port}/${database}`,
		async sql(query, database = "postgres") {
			const { stdout } = await run(exe("psql"), ["-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "-d", database, "-c", query], { env });
			return stdout.trim();
		},
		async dump(database) {
			const { stdout } = await run(exe("pg_dump"), ["-h", "127.0.0.1", "-p", String(port), "-U", "postgres", "--no-owner", database], { env, maxBuffer: 256 * 1024 * 1024 });
			return stdout;
		},
		async stop() {
			if (stopped) return;
			stopped = true;
			try {
				await run(exe("pg_ctl"), ["-D", dataDir, "-m", "immediate", "-w", "-t", "30", "stop"], { env });
			} finally {
				fs.rmSync(root, { recursive: true, force: true });
			}
		},
	};
}

/** Create the owner and app roles and the app database (PG_ROLES). The app
 * role is NOBYPASSRLS, so the tests exercise row-level security. */
export async function createAppDatabase(pg: PgCluster, roles: { owner: string; app: string; database: string }, passwords: { owner: string; app: string }) {
	const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;
	await pg.sql(`CREATE ROLE ${roles.owner} LOGIN PASSWORD ${quote(passwords.owner)} NOSUPERUSER NOBYPASSRLS`);
	await pg.sql(`CREATE ROLE ${roles.app} LOGIN PASSWORD ${quote(passwords.app)} NOSUPERUSER NOBYPASSRLS`);
	await pg.sql(`CREATE DATABASE ${roles.database} OWNER ${roles.owner}`);
	await pg.sql(`GRANT CONNECT ON DATABASE ${roles.database} TO ${roles.app}`);
	// Tables the owner creates (migrations) are usable by the app role; RLS still applies.
	await pg.sql(`GRANT USAGE ON SCHEMA public TO ${roles.app}`, roles.database);
	await pg.sql(`ALTER DEFAULT PRIVILEGES FOR ROLE ${roles.owner} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${roles.app}`, roles.database);
	await pg.sql(`ALTER DEFAULT PRIVILEGES FOR ROLE ${roles.owner} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${roles.app}`, roles.database);
}
