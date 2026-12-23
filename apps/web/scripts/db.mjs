#!/usr/bin/env node
/**
 * Throwaway Postgres for web app development, without Docker when possible
 * (`npm run db -w @orbitutor/web` / `npm run db:stop -w @orbitutor/web`).
 *
 * Runs Homebrew Postgres 18's own binaries on a private cluster in
 * .hosted-dev/pgdata (port 54329, 127.0.0.1 only, socket inside .hosted-dev).
 * It never starts or touches a system service (no `brew services`). Delete
 * .hosted-dev/ to start over.
 *
 * Without these binaries and without PG_BIN, it uses the Docker Postgres of
 * docker-compose.hosted.yml. To start over there:
 * `docker compose -p orbitutor-dev down -v`.
 *
 * Creates, idempotently:
 *  - orbitutor_owner: owns the database; migrations run as this role.
 *  - orbitutor_app: what the app connects as. NOSUPERUSER, NOBYPASSRLS, so
 *    row-level security applies to it. Gets DML on the owner's tables.
 *  - database orbitutor.
 * Passwords are fixed dev values: this cluster holds no real data.
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEV_DIR = path.join(ROOT, ".hosted-dev");
const PGDATA = path.join(DEV_DIR, "pgdata");
const LOG = path.join(DEV_DIR, "postgres.log");
const PORT = 54329;
const PG_BIN = process.env.PG_BIN ?? "/opt/homebrew/opt/postgresql@18/bin";
const SUPERUSER = "postgres";
const OWNER = { name: "orbitutor_owner", password: "orbitutor_owner_dev" };
const APP = { name: "orbitutor_app", password: "orbitutor_app_dev" };
const DATABASE = "orbitutor";

const bin = (name) => {
	const file = path.join(PG_BIN, name);
	if (!fs.existsSync(file)) throw new Error(`${file} not found. Install Homebrew postgresql@18 or set PG_BIN to its bin directory.`);
	return file;
};
const run = (name, args) => execFileSync(bin(name), args, { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
const running = () => spawnSync(bin("pg_ctl"), ["status", "-D", PGDATA], { stdio: "ignore" }).status === 0;
const psql = (database, sql) => run("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", DEV_DIR, "-p", String(PORT), "-U", SUPERUSER, "-d", database, "-tAc", sql]);
const url = (role) => `postgres://${role.name}:${role.password}@127.0.0.1:${PORT}/${DATABASE}`;

function start() {
	fs.mkdirSync(DEV_DIR, { recursive: true });
	// Unix socket paths are limited to ~103 bytes on macOS.
	if (Buffer.byteLength(path.join(DEV_DIR, `.s.PGSQL.${PORT}`)) > 100) throw new Error(`The repo path is too long for a Postgres socket in ${DEV_DIR}`);
	if (!fs.existsSync(path.join(PGDATA, "PG_VERSION"))) {
		run("initdb", ["-D", PGDATA, "-U", SUPERUSER, "--auth-local=trust", "--auth-host=scram-sha-256", "--encoding=UTF8", "--no-locale"]);
	}
	if (!running()) {
		run("pg_ctl", ["start", "-D", PGDATA, "-l", LOG, "-w", "-o", `-p ${PORT} -k '${DEV_DIR}' -c listen_addresses=127.0.0.1`]);
	}
	psql("postgres", `DO $$ BEGIN
		IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${OWNER.name}') THEN
			CREATE ROLE ${OWNER.name} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '${OWNER.password}';
		END IF;
		IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${APP.name}') THEN
			CREATE ROLE ${APP.name} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '${APP.password}';
		END IF;
	END $$;`);
	if (psql("postgres", `SELECT 1 FROM pg_database WHERE datname = '${DATABASE}'`).trim() !== "1") {
		psql("postgres", `CREATE DATABASE ${DATABASE} OWNER ${OWNER.name}`);
	}
	psql(DATABASE, [
		`REVOKE ALL ON DATABASE ${DATABASE} FROM PUBLIC`,
		`GRANT CONNECT ON DATABASE ${DATABASE} TO ${APP.name}`,
		`GRANT USAGE ON SCHEMA public TO ${APP.name}`,
		`ALTER DEFAULT PRIVILEGES FOR ROLE ${OWNER.name} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${APP.name}`,
		`ALTER DEFAULT PRIVILEGES FOR ROLE ${OWNER.name} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${APP.name}`,
	].join("; "));
	console.log(`Postgres is running on 127.0.0.1:${PORT} (data: ${path.relative(ROOT, PGDATA)}, log: ${path.relative(ROOT, LOG)}).`);
	console.log(`DATABASE_URL=${url(APP)}`);
	console.log(`DATABASE_MIGRATION_URL=${url(OWNER)}`);
}

function stop() {
	if (!fs.existsSync(path.join(PGDATA, "PG_VERSION")) || !running()) {
		console.log("The hosted dev Postgres is not running.");
		return;
	}
	run("pg_ctl", ["stop", "-D", PGDATA, "-m", "fast", "-w"]);
	console.log("Stopped the hosted dev Postgres.");
}

/** No Postgres binaries (Homebrew's need Apple silicon): the postgres service
 *  of docker-compose.hosted.yml, which has the same port, roles and database.
 *  `stop` keeps the container, so the data stays between runs. */
const COMPOSE = ["compose", "-p", "orbitutor-dev", "-f", path.join(ROOT, "docker-compose.hosted.yml")];
function docker(...args) {
	try {
		execFileSync("docker", [...COMPOSE, ...args], { stdio: ["ignore", "ignore", "inherit"] });
	} catch {
		throw new Error(`No Postgres in ${PG_BIN}, and Docker did not run its Postgres. Start Docker, or set PG_BIN to a Postgres bin directory.`);
	}
}
function startDocker() {
	docker("up", "-d", "--wait", "postgres");
	console.log(`Postgres is running in Docker on 127.0.0.1:${PORT}.`);
	console.log(`DATABASE_URL=${url(APP)}`);
	console.log(`DATABASE_MIGRATION_URL=${url(OWNER)}`);
}

const command = process.argv[2] ?? "start";
const local = process.env.PG_BIN !== undefined || fs.existsSync(path.join(PG_BIN, "initdb"));
if (command === "start") local ? start() : startDocker();
else if (command === "stop") local ? stop() : docker("stop", "postgres");
else {
	console.error(`Unknown command "${command}". Use start or stop.`);
	process.exit(1);
}
