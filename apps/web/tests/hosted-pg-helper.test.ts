import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startTestDb, type TestDb } from "./helpers/hosted-pg.ts";

let db: TestDb;
before(async () => { db = await startTestDb(); });
after(async () => { await db?.stop(); });

test("the hosted test database applies migrations and enforces RLS for the app role", async () => {
	await db.createUser("user-a");
	await db.createUser("user-b");
	const key = Buffer.alloc(60, 1);
	await db.asUser("user-a", (c) => c.query("INSERT INTO user_deks (user_id, kek_version, wrapped_dek) VALUES ($1, 1, $2)", ["user-a", key]));
	const own = await db.asUser("user-a", (c) => c.query("SELECT user_id FROM user_deks"));
	const other = await db.asUser("user-b", (c) => c.query("SELECT user_id FROM user_deks"));
	assert.deepEqual(own.rows.map((r) => r.user_id), ["user-a"]);
	assert.equal(other.rows.length, 0);
});
