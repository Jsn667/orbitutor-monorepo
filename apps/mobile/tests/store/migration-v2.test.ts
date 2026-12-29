/**
 * ADR 0005, slice S3: a real database with version 1 opens in version 2 with
 * nothing lost, also when the app stops in the change or the disk is full.
 * `tests/helpers/make-store-v1.ts` made the database with the old code.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { migrate, SCHEMA_VERSION } from "@/store/schema";
import { eraseOldPages, VERSION_2 } from "@/store/schema-v2";
import { COPY, PART, saveCopy, type StoreFiles } from "@/store/store-copy";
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
		// The first screen does not wait for the new file.
		expect(store.db.first("SELECT value FROM meta WHERE key = 'old_pages_tries'")).toEqual({
			value: "3",
		});
		store.tidy();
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
			const isDone = db.first<{ user_version: number }>("PRAGMA user_version")!.user_version === 2;
			db.close();
			if (stopped) expectVersion1();
			else expect(isDone).toBe(true);
			if (isDone) break;
		}
		expect(steps).toBeGreaterThan(20);
		expectVersion2().close();
	});

	it("a stop in the new write of the file loses nothing", () => {
		const whole = expectVersion2();
		const rows = oldRows(whole.db, columns);
		whole.close();
		for (let stopAt = 1; stopAt <= 7; stopAt++) {
			const db = openNodeDatabase(file);
			let steps = 0;
			const step = <T>(work: () => T): T => {
				if (++steps >= stopAt) throw new Error("the app stopped");
				return work();
			};
			try {
				eraseOldPages(
					withTransactions({
						exec: (source) => step(() => db.exec(source)),
						run: (source, params) => step(() => db.run(source, ...params)),
						all: (source, params) => step(() => db.all(source, ...params)),
					}),
				);
			} catch {
				/* the first read of the count */
			}
			db.exec("UPDATE meta SET value = '3' WHERE key = 'old_pages_tries'");
			db.close();
			const store = expectVersion2();
			expect({ ...oldRows(store.db, columns), meta: [] }).toEqual({ ...rows, meta: [] });
			store.close();
		}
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
			const sql = withTransactions({
				exec(source) {
					if (source === "VACUUM") throw new Error(message);
					db.exec(source);
				},
				run: (source, params) => db.run(source, ...params),
				all: (source, params) => db.all(source, ...params),
			});
			migrate(sql);
			eraseOldPages(sql);
			// The other work of the store keeps its temporary data in memory, also after a failure.
			expect(db.first("PRAGMA temp_store")).toEqual({ temp_store: 0 });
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

	it("a failed write of the file leaves no large WAL file", () => {
		const db = openNodeDatabase(file);
		migrate(db);
		db.run("INSERT INTO settings (key, json) VALUES ('big', ?)", "x".repeat(2_000_000));
		const sql = withTransactions({
			exec(source) {
				db.exec(source);
				// At its end, the new file is complete in the WAL.
				if (source === "VACUUM") throw new Error("database or disk is full");
			},
			run: (source, params) => db.run(source, ...params),
			all: (source, params) => db.all(source, ...params),
		});
		eraseOldPages(sql);
		expect(fs.statSync(`${file}-wal`).size).toBe(0);
		expect(db.first("SELECT value FROM meta WHERE key = 'old_pages_tries'")).toEqual({
			value: "3",
		});
		db.close();
	});

	describe("the copy from before the change", () => {
		/** The files as the phone has them, with a stop or a full disk at one step. */
		const storeFiles = (fault: Partial<StoreFiles> = {}): StoreFiles => ({
			copyStore: (end) => fs.copyFileSync(file, file + end),
			rename(end, next) {
				// The same rule as the native module: no rename over a file.
				if (fs.existsSync(file + next)) throw new Error("The file exists.");
				fs.renameSync(file + end, file + next);
			},
			remove: (end) => fs.rmSync(file + end, { force: true }),
			...fault,
		});
		const names = () =>
			fs
				.readdirSync(dir)
				.filter((name) => !/-(wal|shm)$/.test(name))
				.sort();
		const stop = () => {
			throw new Error("the app stopped");
		};
		beforeEach(() => jest.spyOn(console, "log").mockImplementation(() => {}));
		afterEach(() => jest.restoreAllMocks());

		it("has all rows of version 1, also the ones that were only in the WAL file", () => {
			const other = openNodeDatabase(file);
			other.exec("PRAGMA journal_mode = WAL");
			other.run("INSERT INTO settings (key, json) VALUES ('late', '1')");
			before = oldRows(other, columns);
			// The app stopped, so the last write is not in the store file yet.
			for (const end of ["", "-wal"]) fs.copyFileSync(file + end, `${file}.kept${end}`);
			other.close();
			for (const end of ["", "-wal"]) fs.renameSync(`${file}.kept${end}`, file + end);
			const store = makeTestStore(file, { storeFiles: storeFiles() });
			expect(names()).toEqual(["store.db", `store.db${COPY}`]);
			store.close();
			fs.rmSync(file);
			fs.renameSync(file + COPY, file);
			expectVersion1();
			// The same way back that a person uses: this app opens the copy and changes it again.
			expectVersion2().close();
		});

		it("stays for the start with the change, and goes away at the next good start", () => {
			const first = makeTestStore(file, { storeFiles: storeFiles() });
			first.tidy();
			expect(names()).toEqual(["store.db", `store.db${COPY}`]);
			first.close();
			const second = makeTestStore(file, { storeFiles: storeFiles() });
			expect(names()).toEqual(["store.db", `store.db${COPY}`]);
			second.tidy();
			expect(names()).toEqual(["store.db"]);
			second.close();
		});

		it("a stop during the copy leaves no false copy, and the next start makes a new one", () => {
			fs.writeFileSync(file + PART, "half of a store");
			const stopped = openNodeDatabase(file);
			const files = storeFiles({
				copyStore(end) {
					fs.writeFileSync(file + end, "half");
					stop();
				},
				// A dead app removes nothing.
				remove: () => {},
			});
			saveCopy(stopped, files);
			stopped.close();
			expect(names()).toEqual(["store.db", `store.db${PART}`]);
			expectVersion1();
			const store = makeTestStore(file, { storeFiles: storeFiles() });
			expect(names()).toEqual(["store.db", `store.db${COPY}`]);
			expect(
				fs
					.readFileSync(file + COPY)
					.subarray(0, 15)
					.toString(),
			).toBe("SQLite format 3");
			store.close();
		});

		it("with no space for the copy, the store opens in version 2 with no copy", () => {
			const full = storeFiles({
				copyStore(end) {
					fs.writeFileSync(file + end, "half");
					throw new Error("There is not enough space on the disk.");
				},
			});
			makeTestStore(file, { storeFiles: full }).close();
			expect(names()).toEqual(["store.db"]);
			expectVersion2().close();
		});

		it.each(["copyStore", "rename", "remove"] as const)(
			"an error in %s stops no start and no change",
			(name) => {
				for (let start = 0; start < 2; start++) {
					const store = makeTestStore(file, { storeFiles: storeFiles({ [name]: stop }) });
					store.tidy();
					store.close();
				}
				expectVersion2().close();
			},
		);

		it("a failed change keeps version 1, and the next start makes the copy again", () => {
			const db = openNodeDatabase(file);
			db.exec("CREATE TABLE settled_hashes (x)");
			expect(() => migrate(db, storeFiles())).toThrow("already exists");
			db.exec("DROP TABLE settled_hashes");
			db.close();
			expect(names()).toContain(`store.db${COPY}`);
			expectVersion1();
			fs.writeFileSync(file + COPY, "the copy of the first try");
			makeTestStore(file, { storeFiles: storeFiles() }).close();
			expect(names()).toEqual(["store.db", `store.db${COPY}`]);
			expect(
				fs
					.readFileSync(file + COPY)
					.subarray(0, 15)
					.toString(),
			).toBe("SQLite format 3");
		});

		it("a new phone makes no copy", () => {
			fs.rmSync(file);
			makeTestStore(file, { storeFiles: storeFiles() }).close();
			expect(names()).toEqual(["store.db"]);
		});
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
