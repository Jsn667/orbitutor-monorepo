/**
 * A throwaway Postgres for hosted-mode unit and contract tests: the e2e
 * harness's cluster launcher (initdb into a temp dir, no Docker, no system
 * service), the owner/app role split (app role is NOBYPASSRLS, so RLS is
 * exercised), and every migration in db/migrations applied as the owner.
 *
 * Until WS1's Better Auth migration lands, a stub `"user"(id)` table is
 * created first so data tables can reference it. Tests insert users with
 * `createUser(id)`.
 */
import pg from "pg";
import { createAppDatabase, startPostgres, type PgCluster } from "../../e2e/stack/postgres.ts";
import { migrate } from "../../scripts/hosted-migrate.mjs";

const ROLES = { owner: "orbitutor_owner", app: "orbitutor_app", database: "orbitutor" };
const PASSWORDS = { owner: "owner-test", app: "app-test" };

export interface TestDb {
	cluster: PgCluster;
	ownerUrl: string;
	appUrl: string;
	/** A pooled connection as the app role (subject to RLS). */
	appPool: pg.Pool;
	/** A pooled connection as the owner role (bypasses RLS as table owner). */
	ownerPool: pg.Pool;
	/** Insert a row into "user" (stub or Better Auth table). */
	createUser(id: string): Promise<void>;
	/** Run `fn` in a transaction as the app role with `app.user_id` set. */
	asUser<T>(userId: string, fn: (client: pg.PoolClient) => Promise<T>): Promise<T>;
	stop(): Promise<void>;
}

export async function startTestDb(): Promise<TestDb> {
	const cluster = await startPostgres();
	await createAppDatabase(cluster, ROLES, PASSWORDS);
	const ownerUrl = cluster.url(ROLES.owner, ROLES.database, PASSWORDS.owner);
	const appUrl = cluster.url(ROLES.app, ROLES.database, PASSWORDS.app);
	const ownerPool = new pg.Pool({ connectionString: ownerUrl, max: 4 });
	await ownerPool.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${ROLES.app}`);
	await ownerPool.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${ROLES.app}`);
	await ownerPool.query(`GRANT USAGE ON SCHEMA public TO ${ROLES.app}`);
	const hasUser = await ownerPool.query(`SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'user'`);
	if (hasUser.rows.length === 0) await ownerPool.query(`CREATE TABLE "user" (id text PRIMARY KEY)`);
	await migrate(ownerPool, { log: () => {} });
	const appPool = new pg.Pool({ connectionString: appUrl, max: 8 });
	return {
		cluster,
		ownerUrl,
		appUrl,
		appPool,
		ownerPool,
		async createUser(id) {
			const cols = await ownerPool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'user' AND is_nullable = 'NO' AND column_default IS NULL`);
			const names = cols.rows.map((r) => r.column_name as string);
			const values = names.map((name) => (name === "id" ? id : name.toLowerCase().includes("email") && !name.toLowerCase().includes("verified") ? `${id}@test.invalid` : name.toLowerCase().endsWith("at") ? new Date() : name.toLowerCase().includes("verified") ? false : id));
			await ownerPool.query(`INSERT INTO "user" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")}) ON CONFLICT DO NOTHING`, values);
		},
		async asUser(userId, fn) {
			const client = await appPool.connect();
			try {
				await client.query("BEGIN");
				await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
				const result = await fn(client);
				await client.query("COMMIT");
				return result;
			} catch (error) {
				await client.query("ROLLBACK").catch(() => {});
				throw error;
			} finally {
				client.release();
			}
		},
		async stop() {
			await appPool.end();
			await ownerPool.end();
			await cluster.stop();
		},
	};
}
