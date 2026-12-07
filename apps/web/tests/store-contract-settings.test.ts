/**
 * Runs the settings family's store contract (tests/store-contract/settings-*.ts,
 * theme-*.ts, prompt-*.ts) against the fs adapters (src/store/settings.ts,
 * themes.ts, prompt-overrides.ts) and the hosted Postgres adapters
 * (src/store/pg/settings.ts, themes.ts, prompt-overrides.ts), plus the
 * fs-only and pg-only cases.
 *
 * The fs side runs under a temp LH_DATA_DIR set before any config-loading
 * import; the pg side runs on a throwaway cluster (tests/helpers/hosted-pg.ts).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-store-contract-settings-"));
process.env.HOME = path.join(TMP, "home");
process.env.LH_DATA_DIR = path.join(TMP, "data");
process.env.LH_AUTH_FILE = path.join(TMP, "auth.json");
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { SETTINGS_FILE, THEMES_DIR, PROMPTS_OVERRIDE_DIR } = await import("@orbitutor/server/config.ts");
const { settingsStore, readFileAccessSettings } = await import("@orbitutor/server/store/settings.ts");
const { themeStore } = await import("@orbitutor/server/store/themes.ts");
const { promptOverrides } = await import("@orbitutor/server/store/prompt-overrides.ts");
const { pgSettingsModule } = await import("../src/store/pg/settings.ts");
const { pgThemesModule } = await import("../src/store/pg/themes.ts");
const { pgPromptOverridesModule } = await import("../src/store/pg/prompt-overrides.ts");
const { startTestDb } = await import("./helpers/hosted-pg.ts");
const { openPgUserStores } = await import("./helpers/pg-store-harness.ts");
const { settingsStoreContract } = await import("./store-contract/settings-cases.ts");
const { themeStoreContract } = await import("./store-contract/theme-cases.ts");
const { promptOverrideStoreContract } = await import("./store-contract/prompt-cases.ts");
type SettingsHarness = import("./store-contract/settings-harness.ts").SettingsHarness;
type TestDb = import("./helpers/hosted-pg.ts").TestDb;

const fsStores = {
	settingsStore,
	fileAccessSettingsStore: { readFileAccessSettings },
	themeStore,
	promptOverrideStore: promptOverrides,
};

const fsHarness: SettingsHarness = {
	name: "fs",
	async reset() {
		for (const target of [SETTINGS_FILE, THEMES_DIR, PROMPTS_OVERRIDE_DIR]) fs.rmSync(target, { recursive: true, force: true });
	},
	stores: () => fsStores,
	async reload() {},
	async injectRecord(value) {
		fs.writeFileSync(SETTINGS_FILE, JSON.stringify(value));
	},
	async persistedRecord() {
		return fs.existsSync(SETTINGS_FILE) ? JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")) : undefined;
	},
	async injectTheme(id, value) {
		fs.mkdirSync(THEMES_DIR, { recursive: true });
		fs.writeFileSync(path.join(THEMES_DIR, `${id}.json`), JSON.stringify(value));
	},
};

let db: TestDb;
const modules = [pgSettingsModule, pgThemesModule, pgPromptOverridesModule] as const;
let user: Awaited<ReturnType<typeof openPgUserStores<typeof modules>>> | null = null;
let userCount = 0;

function current() {
	if (!user) throw new Error("pg harness used before reset()");
	return user;
}

const pgHarness: SettingsHarness = {
	name: "pg",
	async reset() {
		if (user) await user.queue.flush();
		user = await openPgUserStores(db, modules, `settings-user-${++userCount}`);
	},
	stores: () => current().stores,
	reload: () => current().reload(),
	async injectRecord(value) {
		const u = current();
		await u.queue.flush();
		await db.asUser(u.userId, (client) =>
			client.query("INSERT INTO settings (user_id, record) VALUES ($1, $2::jsonb) ON CONFLICT (user_id) DO UPDATE SET record = excluded.record", [u.userId, JSON.stringify(value)]),
		);
		await u.reload();
	},
	async persistedRecord() {
		const u = current();
		await u.queue.flush();
		const { rows } = await db.asUser(u.userId, (client) => client.query<{ record: unknown }>("SELECT record FROM settings WHERE user_id = $1", [u.userId]));
		return rows[0]?.record;
	},
	async injectTheme(id, value) {
		const u = current();
		await u.queue.flush();
		await db.asUser(u.userId, (client) =>
			client.query("INSERT INTO themes (user_id, id, json) VALUES ($1, $2, $3::json) ON CONFLICT (user_id, id) DO UPDATE SET json = excluded.json", [u.userId, id, JSON.stringify(value)]),
		);
		await u.reload();
	},
};

before(async () => {
	db = await startTestDb();
});
after(async () => {
	if (user) await user.queue.flush().catch(() => {});
	await db?.stop();
	fs.rmSync(TMP, { recursive: true, force: true });
});

for (const harness of [fsHarness, pgHarness]) {
	settingsStoreContract(harness);
	themeStoreContract(harness);
	promptOverrideStoreContract(harness);
}

describe("settings store, fs only", () => {
	it("corrupt settings.json → null (first-boot semantics), never throws; file access fails closed", async () => {
		await fsHarness.reset();
		fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
		fs.writeFileSync(SETTINGS_FILE, "{not json", "utf-8");
		assert.equal(settingsStore.readSettings(), null);
		assert.equal(readFileAccessSettings().ok, false);
	});
});

describe("settings tables, pg only", () => {
	it("rows are visible only to their owner (RLS), and deleting the user removes them (FK cascade)", async () => {
		const a = await openPgUserStores(db, modules, "settings-rls-a");
		const b = await openPgUserStores(db, modules, "settings-rls-b");
		a.stores.settingsStore.writeSettings({ version: 1, graph: { enabled: false } });
		a.stores.themeStore.writeTheme("mine", { name: "Mine", mode: "dark", colors: (await import("@orbitutor/core/themes")).BUILTIN_THEMES[0]!.colors });
		a.stores.promptOverrideStore.writeOverride("system-prompt.md", "a's prompt");
		await a.queue.flush();
		const tables = ["settings", "themes", "prompt_overrides"];
		for (const table of tables) {
			const own = await db.asUser("settings-rls-a", (c) => c.query(`SELECT count(*)::int AS n FROM ${table}`));
			const other = await db.asUser("settings-rls-b", (c) => c.query(`SELECT count(*)::int AS n FROM ${table} WHERE user_id = 'settings-rls-a'`));
			const unset = await db.appPool.query(`SELECT count(*)::int AS n FROM ${table}`);
			assert.equal(own.rows[0].n, 1, `${table}: the owner sees its row`);
			assert.equal(other.rows[0].n, 0, `${table}: another user sees none`);
			assert.equal(unset.rows[0].n, 0, `${table}: no app.user_id matches no rows`);
		}
		await b.reload();
		assert.equal(b.stores.settingsStore.readSettings(), null);
		assert.deepEqual(b.stores.themeStore.listThemes(), []);
		assert.deepEqual(b.stores.promptOverrideStore.listOverrides(), []);
		await db.ownerPool.query(`DELETE FROM "user" WHERE id = 'settings-rls-a'`);
		for (const table of tables) {
			const left = await db.ownerPool.query(`SELECT count(*)::int AS n FROM ${table} WHERE user_id = 'settings-rls-a'`);
			assert.equal(left.rows[0].n, 0, `${table}: cascaded`);
		}
	});

	it("a failed write rejects flush(); the next flush keeps rejecting (the cache is invalid)", async () => {
		const u = await openPgUserStores(db, modules, "settings-failing");
		// Postgres text cannot hold NUL: the write fails in the database.
		u.stores.promptOverrideStore.writeOverride("system-prompt.md", "nul \u0000 byte");
		await assert.rejects(u.queue.flush());
		await assert.rejects(u.queue.flush());
	});
});
