#!/usr/bin/env node
/**
 * The web app's SQL migrations (`npm run migrate -w @orbitutor/web`).
 *
 * Applies db/migrations/NNNN_name.sql in order, each in its own transaction,
 * recording it in `schema_migrations`. Connects with DATABASE_MIGRATION_URL
 * (the owner role; the app role never runs DDL). An advisory lock serializes
 * concurrent runners. An applied migration whose file changed is refused:
 * add a new migration instead of editing one.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations");
const NAME = /^(\d{4})_([a-z0-9_]+)\.sql$/;
// Any constant works; it only has to be the same for every runner.
const LOCK_KEY = 7_265_301;

/** The migration files in order: {version, name, file, sql, checksum}. */
export function listMigrations(directory = MIGRATIONS_DIR) {
	const migrations = [];
	for (const entry of fs.readdirSync(directory).sort()) {
		if (!entry.endsWith(".sql")) continue;
		const match = NAME.exec(entry);
		if (!match) throw new Error(`Migration file name must be NNNN_name.sql (lowercase): ${entry}`);
		const sql = fs.readFileSync(path.join(directory, entry), "utf8");
		migrations.push({ version: match[1], name: match[2], file: entry, sql, checksum: createHash("sha256").update(sql).digest("hex") });
	}
	for (let i = 1; i < migrations.length; i++) {
		if (migrations[i].version === migrations[i - 1].version) throw new Error(`Two migrations share version ${migrations[i].version}`);
	}
	return migrations;
}

/** Apply pending migrations through a connected `pg` client. Returns the applied files. */
export async function migrate(client, { directory = MIGRATIONS_DIR, log = () => {} } = {}) {
	const migrations = listMigrations(directory);
	await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
	try {
		await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
			version text PRIMARY KEY,
			name text NOT NULL,
			checksum text NOT NULL,
			applied_at timestamptz NOT NULL DEFAULT now()
		)`);
		const { rows } = await client.query("SELECT version, checksum FROM schema_migrations");
		const applied = new Map(rows.map((row) => [row.version, row.checksum]));
		const done = [];
		for (const migration of migrations) {
			const checksum = applied.get(migration.version);
			if (checksum !== undefined) {
				if (checksum !== migration.checksum) throw new Error(`Migration ${migration.file} changed after it was applied`);
				continue;
			}
			await client.query("BEGIN");
			try {
				await client.query(migration.sql);
				await client.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)", [migration.version, migration.name, migration.checksum]);
				await client.query("COMMIT");
			} catch (error) {
				await client.query("ROLLBACK");
				throw new Error(`Migration ${migration.file} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
			}
			log(`applied ${migration.file}`);
			done.push(migration.file);
		}
		return done;
	} finally {
		await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]);
	}
}

async function main() {
	const connectionString = process.env.DATABASE_MIGRATION_URL;
	if (!connectionString) throw new Error("DATABASE_MIGRATION_URL is not set");
	const { default: pg } = await import("pg");
	const client = new pg.Client({ connectionString });
	await client.connect();
	try {
		const done = await migrate(client, { log: (line) => console.log(line) });
		console.log(done.length ? `Applied ${done.length} migration(s).` : "No pending migrations.");
	} finally {
		await client.end();
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	});
}
