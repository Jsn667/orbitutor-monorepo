/**
 * Runs the graph family's store contract (tests/store-contract/graph-*.ts)
 * against the fs adapters (src/store/graph.ts, graph-format.ts,
 * render-settings.ts, source-organization.ts) and the hosted Postgres
 * adapters (src/store/pg/graph.ts, graph-meta.ts), plus the cross-adapter
 * parity and golden-fixture round trip, and the pg-only isolation checks.
 *
 * The fs side runs under a temp LH_DATA_DIR set before any config-loading
 * import; the pg side runs on a throwaway cluster (tests/helpers/hosted-pg.ts).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { GOLDEN_DATA_DIR } from "@orbitutor/server/testing/fixtures.ts";

const GOLDEN = GOLDEN_DATA_DIR;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-store-contract-graph-"));
process.env.LH_DATA_DIR = TMP;
fs.cpSync(path.join(GOLDEN, "chats"), path.join(TMP, "chats"), { recursive: true });

const { GRAPH_FORMAT_FILE, LEDGER_FILES, PATHS } = await import("@orbitutor/server/config.ts");
const { graphStore } = await import("@orbitutor/server/store/graph.ts");
const { assertGraphFormat, readGraphFormat } = await import("@orbitutor/server/store/graph-format.ts");
const { readRenderSettings, writeRenderSettings } = await import("@orbitutor/server/store/render-settings.ts");
const { sourceOrganizationStore } = await import("@orbitutor/server/store/source-organization.ts");
const { chatStore } = await import("@orbitutor/server/store/chats.ts");
const { pgGraphModule } = await import("../src/store/pg/graph.ts");
const { pgGraphMetaModule } = await import("../src/store/pg/graph-meta.ts");
const { startTestDb } = await import("./helpers/hosted-pg.ts");
const { openPgUserStores } = await import("./helpers/pg-store-harness.ts");
const { graphStoreContract } = await import("./store-contract/graph-cases.ts");
const { graphMetaContract } = await import("./store-contract/graph-meta-cases.ts");
const { graphParity } = await import("./store-contract/graph-parity.ts");
type GraphHarness = import("./store-contract/graph-harness.ts").GraphHarness;
type LedgerName = import("./store-contract/graph-harness.ts").LedgerName;
type TestDb = import("./helpers/hosted-pg.ts").TestDb;

const FS_LEDGER: Record<LedgerName, string> = {
	nodes: LEDGER_FILES.nodes,
	chains: LEDGER_FILES.chains,
	checkpoints: LEDGER_FILES.sessions,
	coverage: LEDGER_FILES.coverage,
};

const fsStores = {
	graphStore,
	graphFormatStore: { assertGraphFormat, readGraphFormat },
	renderSettingsStore: { readRenderSettings, writeRenderSettings },
	sourceOrganizationStore,
};

const fsHarness: GraphHarness & { loadGraphDir(dir: string): Promise<void> } = {
	name: "fs",
	async reset() {
		fs.rmSync(PATHS.graph, { recursive: true, force: true });
	},
	stores: () => fsStores,
	async reload() {},
	async injectLine(ledger, value) {
		fs.mkdirSync(PATHS.graph, { recursive: true });
		fs.appendFileSync(FS_LEDGER[ledger], `${JSON.stringify(value)}\n`);
	},
	async setFormatStamp(version) {
		fs.mkdirSync(PATHS.graph, { recursive: true });
		fs.writeFileSync(GRAPH_FORMAT_FILE, JSON.stringify({ version }));
	},
	async formatStamp() {
		if (!fs.existsSync(GRAPH_FORMAT_FILE)) return null;
		return (JSON.parse(fs.readFileSync(GRAPH_FORMAT_FILE, "utf8")) as { version: number }).version;
	},
	async persistedLines(ledger) {
		if (!fs.existsSync(FS_LEDGER[ledger])) return [];
		return fs.readFileSync(FS_LEDGER[ledger], "utf8").split("\n").filter((line) => line.length > 0);
	},
	async loadGraphDir(dir) {
		await this.reset();
		fs.cpSync(dir, PATHS.graph, { recursive: true });
	},
};

let db: TestDb;
const modules = [pgGraphModule, pgGraphMetaModule] as const;
let user: Awaited<ReturnType<typeof openPgUserStores<typeof modules>>> | null = null;
let userCount = 0;
const LEDGER_TABLES: Record<LedgerName, string> = { nodes: "graph_nodes", chains: "graph_chains", checkpoints: "graph_checkpoints", coverage: "graph_coverage" };

function current() {
	if (!user) throw new Error("pg harness used before reset()");
	return user;
}

const pgHarness: GraphHarness = {
	name: "pg",
	async reset() {
		if (user) await user.queue.flush();
		user = await openPgUserStores(db, modules, `graph-user-${++userCount}`);
	},
	stores: () => current().stores,
	reload: () => current().reload(),
	async injectLine(ledger, value) {
		const u = current();
		await u.queue.flush();
		const json = JSON.stringify(value);
		await db.asUser(u.userId, (client) =>
			ledger === "nodes"
				? client.query("INSERT INTO graph_nodes (user_id, node_id, json) VALUES ($1, $2, $3::json)", [u.userId, "", json])
				: client.query(`INSERT INTO ${LEDGER_TABLES[ledger]} (user_id, json) VALUES ($1, $2::json)`, [u.userId, json]),
		);
		await u.reload();
	},
	async setFormatStamp(version) {
		const u = current();
		await u.queue.flush();
		await db.asUser(u.userId, (client) =>
			client.query(
				"INSERT INTO graph_meta (user_id, key, json) VALUES ($1, 'format', $2::json) ON CONFLICT (user_id, key) DO UPDATE SET json = excluded.json",
				[u.userId, JSON.stringify({ version })],
			),
		);
		await u.reload();
	},
	async formatStamp() {
		const u = current();
		await u.queue.flush();
		const { rows } = await db.asUser(u.userId, (client) => client.query<{ json: { version: number } }>("SELECT json FROM graph_meta WHERE user_id = $1 AND key = 'format'", [u.userId]));
		return rows[0]?.json.version ?? null;
	},
	async persistedLines(ledger) {
		const u = current();
		await u.queue.flush();
		const { rows } = await db.asUser(u.userId, (client) =>
			client.query<{ json: string }>(`SELECT json::text AS json FROM ${LEDGER_TABLES[ledger]} WHERE user_id = $1 ORDER BY seq`, [u.userId]),
		);
		return rows.map((row) => row.json);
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
	graphStoreContract(harness);
	graphMetaContract(harness);
}

graphParity({ fs: fsHarness, pg: pgHarness, chatStore, goldenGraphDir: path.join(GOLDEN, "graph"), chatId: "chat_mv27rrra_feff23b6" });

describe("graph store, fs only", () => {
	it("a torn append (not JSON) is skipped, never fatal", async () => {
		await fsHarness.reset();
		graphStore.appendNode({ id: "n_ok", name: "Ok", statement: "Ok.", aliases: [], createdAt: "x", provenance: [] });
		fs.appendFileSync(LEDGER_FILES.nodes, "{not json}\n");
		assert.deepEqual(graphStore.readNodes().map((n) => n.id), ["n_ok"]);
	});
});

describe("graph tables, pg only", () => {
	it("rows are visible only to their owner (RLS), and deleting the user removes them (FK cascade)", async () => {
		const a = await openPgUserStores(db, modules, "graph-rls-a");
		const b = await openPgUserStores(db, modules, "graph-rls-b");
		a.stores.graphStore.appendNode({ id: "n_a", name: "A", statement: "A.", aliases: [], createdAt: "x", provenance: [] });
		a.stores.graphStore.appendChain({ id: "arg_a", premises: ["n_a"], conclusion: "n_a", provenance: [], createdAt: "x" });
		a.stores.graphStore.appendCheckpoint({ chatId: "c", foldedAt: "x" });
		a.stores.graphStore.appendCoverage({ chatId: "c", fp: "f", tokens: 1, foldedAt: "x" });
		a.stores.graphStore.upsertSource({ id: "src_a", filePath: "/a.md", importedAt: "x" });
		a.stores.graphStore.writePositions({ n_a: { x: 1, y: 1 } });
		a.stores.renderSettingsStore.writeRenderSettings({});
		await a.queue.flush();
		const tables = ["graph_nodes", "graph_chains", "graph_checkpoints", "graph_coverage", "graph_sources", "graph_positions", "graph_meta"];
		for (const table of tables) {
			const own = await db.asUser("graph-rls-a", (c) => c.query(`SELECT count(*)::int AS n FROM ${table}`));
			const other = await db.asUser("graph-rls-b", (c) => c.query(`SELECT count(*)::int AS n FROM ${table} WHERE user_id = 'graph-rls-a'`));
			const unset = await db.appPool.query(`SELECT count(*)::int AS n FROM ${table}`);
			assert.ok(own.rows[0].n > 0, `${table}: the owner sees its rows`);
			assert.equal(other.rows[0].n, 0, `${table}: another user sees none`);
			assert.equal(unset.rows[0].n, 0, `${table}: no app.user_id matches no rows`);
		}
		await b.reload();
		assert.deepEqual(b.stores.graphStore.readNodes(), [], "another user's load is empty");
		await assert.rejects(
			db.asUser("graph-rls-b", (c) => c.query("INSERT INTO graph_nodes (user_id, node_id, json) VALUES ('graph-rls-a', 'n_x', '{}')")),
			/row-level security/,
			"a user cannot write another user's rows",
		);
		await db.ownerPool.query(`DELETE FROM "user" WHERE id = 'graph-rls-a'`);
		for (const table of tables) {
			const left = await db.ownerPool.query(`SELECT count(*)::int AS n FROM ${table} WHERE user_id = 'graph-rls-a'`);
			assert.equal(left.rows[0].n, 0, `${table}: cascaded`);
		}
	});

	it("a rewrite is ONE PgWrite: its delete and reinsert commit together or not at all", async () => {
		const u = await openPgUserStores(db, modules, "graph-rewrite-atomic");
		const n = (id: string) => ({ id, name: id, statement: id, aliases: [], createdAt: "x", provenance: [] });
		u.stores.graphStore.appendNode(n("n_1"));
		u.stores.graphStore.appendNode(n("n_2"));
		u.stores.graphStore.appendCoverage({ chatId: "c", fp: "f", tokens: 1, foldedAt: "x" });
		await u.queue.flush();
		const writes: Array<Parameters<typeof u.queue.enqueue>[0]> = [];
		const snapshot = await db.asUser(u.userId, (c) => pgGraphModule.load(c, u.userId));
		const { graphStore: recorded } = pgGraphModule.create(snapshot, {
			userId: u.userId,
			queue: { enqueue: (w) => writes.push(w), flush: async () => {} },
			blobs: { put: async () => {}, get: async () => null, delete: async () => {}, list: async () => [] },
		});
		recorded.rewriteLedgers({ nodes: [n("n_2")], coverage: [] });
		assert.equal(writes.length, 1, "the whole rewrite is one queued write");
		// The write fails at its last statement: the transaction rolls back and
		// no ledger is left half-replaced.
		await assert.rejects(
			db.asUser(u.userId, async (client) => {
				let statements = 0;
				const original = client.query.bind(client);
				const sabotaged = new Proxy(client, {
					get(target, key, receiver) {
						if (key !== "query") return Reflect.get(target, key, receiver);
						return (...args: unknown[]) => {
							statements++;
							if (statements === 3) return Promise.reject(new Error("synthetic failure"));
							return (original as (...a: unknown[]) => unknown)(...args);
						};
					},
				});
				await writes[0]!(sabotaged);
			}),
			/synthetic failure/,
		);
		await u.reload();
		assert.deepEqual(u.stores.graphStore.readNodes().map((x) => x.id), ["n_1", "n_2"], "nodes untouched");
		assert.equal(u.stores.graphStore.readCoverage().length, 1, "coverage untouched");
		await db.asUser(u.userId, (client) => writes[0]!(client));
		await u.reload();
		assert.deepEqual(u.stores.graphStore.readNodes().map((x) => x.id), ["n_2"]);
		assert.deepEqual(u.stores.graphStore.readCoverage(), []);
	});
});
