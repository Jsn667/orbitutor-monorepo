/**
 * The hosted-mode migrations runner (scripts/hosted-migrate.mjs), against a
 * recording fake `pg` client: ordering, one transaction per migration,
 * bookkeeping, and refusal of edited or misnamed migrations. The real
 * Postgres path is `npm run hosted:db && npm run hosted:migrate`.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { listMigrations, migrate, MIGRATIONS_DIR } from "../scripts/hosted-migrate.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-migrate-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function directory(files: Record<string, string>): string {
	const dir = fs.mkdtempSync(path.join(root, "m-"));
	for (const [name, sql] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), sql);
	return dir;
}

function fakeClient(applied: { version: string; checksum: string }[] = [], failOn?: string) {
	const queries: string[] = [];
	return {
		queries,
		async query(text: string, values?: unknown[]) {
			queries.push(values ? `${text.split(/\s+/).slice(0, 3).join(" ")} ${JSON.stringify(values[0])}` : text.trim().split("\n")[0]!.trim());
			if (failOn && text === failOn) throw new Error("syntax error");
			if (text.startsWith("SELECT version, checksum")) return { rows: applied };
			return { rows: [] };
		},
	};
}

describe("hosted migrations runner", () => {
	it("ships a valid migrations directory", () => {
		const migrations = listMigrations(MIGRATIONS_DIR);
		assert.equal(migrations[0]?.file, "0000_init.sql");
	});

	it("applies pending migrations in order, each in a transaction, under a lock", async () => {
		const dir = directory({ "0001_b.sql": "B;", "0000_a.sql": "A;", "README.txt": "ignored" });
		const client = fakeClient();
		assert.deepEqual(await migrate(client, { directory: dir }), ["0000_a.sql", "0001_b.sql"]);
		assert.deepEqual(client.queries, [
			"SELECT pg_advisory_lock($1) 7265301",
			"CREATE TABLE IF NOT EXISTS schema_migrations (",
			"SELECT version, checksum FROM schema_migrations",
			"BEGIN", "A;", 'INSERT INTO schema_migrations "0000"', "COMMIT",
			"BEGIN", "B;", 'INSERT INTO schema_migrations "0001"', "COMMIT",
			"SELECT pg_advisory_unlock($1) 7265301",
		]);
	});

	it("skips applied migrations and refuses an edited one", async () => {
		const dir = directory({ "0000_a.sql": "A;", "0001_b.sql": "B;" });
		const [a] = listMigrations(dir);
		const done = fakeClient([{ version: "0000", checksum: a!.checksum }]);
		assert.deepEqual(await migrate(done, { directory: dir }), ["0001_b.sql"]);
		const edited = fakeClient([{ version: "0000", checksum: "something-else" }]);
		await assert.rejects(migrate(edited, { directory: dir }), /0000_a\.sql changed after it was applied/);
		assert.equal(edited.queries.at(-1), "SELECT pg_advisory_unlock($1) 7265301");
	});

	it("rolls back a failing migration and stops", async () => {
		const dir = directory({ "0000_a.sql": "BAD;", "0001_b.sql": "B;" });
		const client = fakeClient([], "BAD;");
		await assert.rejects(migrate(client, { directory: dir }), /0000_a\.sql failed: syntax error/);
		assert.ok(client.queries.includes("ROLLBACK"));
		assert.ok(!client.queries.includes("B;"));
	});

	it("refuses misnamed and duplicate-version files", () => {
		assert.throws(() => listMigrations(directory({ "1_a.sql": "" })), /NNNN_name\.sql/);
		assert.throws(() => listMigrations(directory({ "0000_A.sql": "" })), /NNNN_name\.sql/);
		assert.throws(() => listMigrations(directory({ "0000_a.sql": "", "0000_b.sql": "" })), /share version 0000/);
	});
});
