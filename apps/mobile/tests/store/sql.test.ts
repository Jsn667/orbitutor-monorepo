/** The transactions of the SQL seam, also when SQLite refuses a step. */
import { isDiskFull, withTransactions, type SqlDatabase } from "@/store/sql";

import { openNodeDatabase } from "../helpers/node-sql";

/** A database that fails at one text. `gone`: SQLite ended the transaction itself. */
function failing(db: SqlDatabase, source: string, gone = false) {
	const state = { on: false };
	const sql = withTransactions({
		exec(text) {
			if (state.on && text === source) {
				if (gone) db.exec("ROLLBACK");
				throw new Error("database or disk is full");
			}
			db.exec(text);
		},
		run: (text, params) => db.run(text, ...params),
		all: (text, params) => db.all(text, ...params),
	});
	return { sql, state };
}

describe("transactions", () => {
	let db: ReturnType<typeof openNodeDatabase>;
	beforeEach(() => {
		db = openNodeDatabase();
		db.exec("CREATE TABLE t (a INTEGER)");
	});
	afterEach(() => db.close());
	const rows = () => db.all<{ a: number }>("SELECT a FROM t").map(({ a }) => a);

	it.each([false, true])(
		"saves again after a full disk stopped a commit (SQLite rolled back: %s)",
		(gone) => {
			const { sql, state } = failing(db, "COMMIT", gone);
			state.on = true;
			expect(() => sql.transaction(() => sql.run("INSERT INTO t VALUES (1)"))).toThrow(
				"database or disk is full",
			);
			state.on = false;
			expect(rows()).toEqual([]);
			sql.transaction(() => sql.run("INSERT INTO t VALUES (2)"));
			expect(() =>
				sql.transaction(() => {
					sql.run("INSERT INTO t VALUES (3)");
					throw new Error("stop");
				}),
			).toThrow("stop");
			expect(rows()).toEqual([2]);
		},
	);

	it("undoes only the inner transaction when the outer one goes on", () => {
		db.transaction(() => {
			db.run("INSERT INTO t VALUES (1)");
			expect(() =>
				db.transaction(() => {
					db.run("INSERT INTO t VALUES (2)");
					throw new Error("inner");
				}),
			).toThrow("inner");
		});
		expect(rows()).toEqual([1]);
	});

	it("runs a step after the commit, and drops it with its transaction", () => {
		const done: string[] = [];
		db.transaction(() => {
			db.afterCommit(() => done.push("outer"));
			expect(() =>
				db.transaction(() => {
					db.afterCommit(() => done.push("inner"));
					throw new Error("x");
				}),
			).toThrow();
			expect(done).toEqual([]);
		});
		expect(done).toEqual(["outer"]);
		expect(() =>
			db.transaction(() => {
				db.afterCommit(() => done.push("lost"));
				throw new Error("x");
			}),
		).toThrow();
		db.transaction(() => {});
		expect(done).toEqual(["outer"]);
		db.afterCommit(() => done.push("now"));
		expect(done).toEqual(["outer", "now"]);
	});

	it("knows the error of a full disk", () => {
		db.exec("PRAGMA max_page_count = 2");
		let error: unknown;
		try {
			for (let i = 0; i < 5000; i++) db.run("INSERT INTO t VALUES (?)", i);
		} catch (e) {
			error = e;
		}
		expect(isDiskFull(error)).toBe(true);
		expect(isDiskFull(new Error("no such table: t"))).toBe(false);
	});
});
