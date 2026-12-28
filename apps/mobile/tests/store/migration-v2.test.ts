/**
 * ADR 0005, slice S3: a real database with version 1 opens in version 2 with
 * nothing lost, also when the app stops in the change or the disk is full.
 * `tests/helpers/make-store-v1.ts` made the database with the old code.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { migrate, SCHEMA_VERSION } from "@/store/schema";
import { VERSION_2 } from "@/store/schema-v2";
import { isDiskFull, withTransactions, type SqlDatabase } from "@/store/sql";

import { makeTestStore } from "../helpers/local-store";
import { openNodeDatabase } from "../helpers/node-sql";
import { PNG, RAW, V1_LESSON, writeStoreV1 } from "../helpers/store-v1";

type Rows = Record<string, Record<string, unknown>[]>;
/** Each row of each old table, with only the old columns. */
function oldRows(db: SqlDatabase, columns: Record<string, string[]>): Rows {
	return Object.fromEntries(
		Object.entries(columns).map(([table, names]) => [
			table,
			db.all(`SELECT ${names.join(", ")} FROM ${table} ORDER BY rowid`),
		]),
	);
}
const columnsOf = (db: SqlDatabase): Record<string, string[]> =>
	Object.fromEntries(
		db
			.all<{ name: string }>(
				"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
			)
			.map(({ name }) => [
				name,
				db.all<{ name: string }>(`PRAGMA table_info(${name})`).map((column) => column.name),
			]),
	);
const hasRaw = (value: unknown) => JSON.stringify(value).includes(RAW);

describe("the change from version 1 to version 2", () => {
	let dir: string;
	let file: string;
	let columns: Record<string, string[]>;
	let before: Rows;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-v1-"));
		file = path.join(dir, "store.db");
		writeStoreV1(file);
		const db = openNodeDatabase(file);
		expect(db.first("PRAGMA user_version")).toEqual({ user_version: 1 });
		columns = columnsOf(db);
		before = oldRows(db, columns);
		db.close();
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	/** The file still has version 1 with all rows. */
	function expectVersion1() {
		const db = openNodeDatabase(file);
		expect(db.first("PRAGMA user_version")).toEqual({ user_version: 1 });
		expect(oldRows(db, columns)).toEqual(before);
		expect(columnsOf(db)).toEqual(columns);
		db.close();
	}
	function expectVersion2() {
		const store = makeTestStore(file);
		const { meta: oldMeta, ...old } = before;
		const { meta, ...after } = oldRows(store.db, columns);
		expect(meta).toEqual(expect.arrayContaining(oldMeta!));
		for (const [table, rows] of Object.entries(old)) {
			expect(after[table]).toHaveLength(rows.length);
			rows.forEach((row, i) => {
				// Only a row with the words of a provider can change.
				if (!hasRaw(row)) expect(after[table]![i]).toEqual(row);
			});
		}
		expect(hasRaw(after)).toBe(false);
		expect(store.db.first("PRAGMA user_version")).toEqual({ user_version: SCHEMA_VERSION });
		expect(store.db.first("PRAGMA integrity_check")).toEqual({ integrity_check: "ok" });
		return store;
	}

	it("the test database has data in each old table", () => {
		for (const rows of Object.values(before)) expect(rows.length).toBeGreaterThan(0);
		expect(before.messages!.length).toBeGreaterThan(20);
		expect(hasRaw(before.messages) && hasRaw(before.chats) && hasRaw(before.jobs)).toBe(true);
	});

	it("keeps each row, and the stores read it as before", () => {
		const store = expectVersion2();
		const lesson = store.chats.getChat(V1_LESSON)!;
		expect(lesson.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3", "m4"]);
		expect(lesson.settings).toEqual({ model: { provider: "openai", id: "gpt-test" } });
		expect(lesson.sideChats![0]!.messages.map((m) => m.id)).toEqual(["q1", "a1"]);
		expect(store.graph.readNodes()).toHaveLength(before.graph_nodes!.length - 1);
		// An old name has an unknown time. Thus each name with a known time wins.
		const read = store.sync.families.read(V1_LESSON);
		expect(read).toMatchObject({
			state: "ok",
			family: { versions: [{ name: { value: "Phone lesson", change: 0, by: "phone" } }] },
		});
		expect(store.sync.families.read("chat_newer_00000001")).toEqual({ state: "newer" });
		expect(store.sync.families.read("chat_practice_00000001")).toEqual({ state: "unreadable" });
		expect(store.sync.families.read("chat_mirror_00000001")).toEqual({ state: "missing" });
		store.close();
	});

	it("keeps the picture of a lesson", () => {
		const store = makeTestStore(file);
		const row = store.db.first<{ snapshot_id: string }>("SELECT snapshot_id FROM image_snapshots")!;
		store.files.write(`${row.snapshot_id}.png`, PNG);
		expect(store.chats.getChat(V1_LESSON)!.imageSnapshots![row.snapshot_id]!.data).toBe(PNG);
		store.close();
	});

	it("leaves no words of a provider in the files, also not on an old page", () => {
		expect(fs.readFileSync(file).includes(RAW)).toBe(true);
		const store = makeTestStore(file);
		for (const name of fs.readdirSync(dir))
			expect(fs.readFileSync(path.join(dir, name)).includes(RAW)).toBe(false);
		expect(store.chats.getChat(V1_LESSON)!.messages[3]).toMatchObject({
			errorMessage: "The provider refused your API key. Check it in Settings, Providers.",
		});
		expect(store.db.first("SELECT * FROM meta WHERE key = 'old_pages_tries'")).toBeNull();
		store.close();
	});

	it("keeps version 1 when the app stops at any step, and the next start ends the change", () => {
		// Each step of the change is one call of the driver. Stop at each one.
		let steps = 0;
		for (let stopAt = 1; stopAt < 500; stopAt++) {
			const db = openNodeDatabase(file);
			steps = 0;
			let dead = false;
			const step = <T>(work: () => T): T => {
				if (dead || ++steps === stopAt) {
					dead = true; // a dead app does nothing more, also no ROLLBACK
					throw new Error("the app stopped");
				}
				return work();
			};
			const driver = withTransactions({
				exec: (source) => step(() => db.exec(source)),
				run: (source, params) => step(() => db.run(source, ...params)),
				all: (source, params) => step(() => db.all(source, ...params)),
			});
			let stopped = true;
			try {
				migrate(driver);
				stopped = false;
			} catch {
				/* checked below */
			}
			// `eraseOldPages` catches its errors, so a stop there gives a store with version 2.
			const isDone = db.first<{ user_version: number }>("PRAGMA user_version")!.user_version === 2;
			db.close();
			if (stopped) expectVersion1();
			else expect(isDone).toBe(true);
			if (isDone) break;
		}
		expect(steps).toBeGreaterThan(20);
		expectVersion2().close();
	});

	it("keeps version 1 when one statement of the new schema fails", () => {
		const statements = VERSION_2.split(";").length;
		expect(statements).toBeGreaterThan(30);
		const db = openNodeDatabase(file);
		// A table with a name of version 2 stops the change in the middle of the statements.
		db.exec("CREATE TABLE settled_hashes (x)");
		expect(() => migrate(db)).toThrow("already exists");
		db.exec("DROP TABLE settled_hashes");
		db.close();
		expectVersion1();
		expectVersion2().close();
	});

	it("keeps version 1 on a full disk, and opens when there is space", () => {
		const db = openNodeDatabase(file);
		const { page_count: pages } = db.first<{ page_count: number }>("PRAGMA page_count")!;
		let refused = 0;
		for (let more = 0; more < 500; more++) {
			db.exec(`PRAGMA max_page_count = ${pages + more}`);
			try {
				migrate(db);
				break;
			} catch (error) {
				expect(isDiskFull(error)).toBe(true);
				expect(db.first("PRAGMA user_version")).toEqual({ user_version: 1 });
				expect(oldRows(db, columns)).toEqual(before);
				refused++;
			}
		}
		expect(refused).toBeGreaterThan(3);
		db.close();
		expectVersion2().close();
	});

	it("opens the lessons when the file cannot be written again, and tries at the next start", () => {
		const open = (message: string) => {
			const db = openNodeDatabase(file);
			migrate(
				withTransactions({
					exec(source) {
						if (source === "VACUUM") throw new Error(message);
						db.exec(source);
					},
					run: (source, params) => db.run(source, ...params),
					all: (source, params) => db.all(source, ...params),
				}),
			);
			const tries = db.first<{ value: string }>(
				"SELECT value FROM meta WHERE key = 'old_pages_tries'",
			)!.value;
			db.close();
			return tries;
		};
		// A full disk is no try. Each other failure is one, and the third is the last.
		expect(open("database or disk is full")).toBe("3");
		expect(["a", "b", "c", "d"].map(open)).toEqual(["2", "1", "0", "0"]);
	});

	it("a second open changes nothing", () => {
		makeTestStore(file).close();
		const db = openNodeDatabase(file);
		const first = oldRows(db, columnsOf(db));
		migrate(db);
		expect(oldRows(db, columnsOf(db))).toEqual(first);
		db.close();
	});
});
