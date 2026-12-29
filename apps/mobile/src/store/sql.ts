/**
 * The small SQLite seam of the local store (issue 09). The adapters use only
 * this interface, so the same code runs on `expo-sqlite` on the phone
 * (`expo-sql.ts`) and on `node:sqlite` in Jest (`tests/helpers/node-sql.ts`).
 * All calls are synchronous, because the shared storage ports of the fork
 * (`src/core/ports.ts`) are synchronous.
 */

export type SqlValue = string | number | null;

export interface SqlRunResult {
	/** The number of rows that the statement changed. */
	changes: number;
}

/** The driver calls. `transaction` is added by `withTransactions`. */
export interface SqlDriver {
	exec(source: string): void;
	run(source: string, params: readonly SqlValue[]): SqlRunResult;
	all(source: string, params: readonly SqlValue[]): Record<string, unknown>[];
}

export interface SqlDatabase {
	exec(source: string): void;
	run(source: string, ...params: SqlValue[]): SqlRunResult;
	all<T = Record<string, unknown>>(source: string, ...params: SqlValue[]): T[];
	first<T = Record<string, unknown>>(source: string, ...params: SqlValue[]): T | null;
	/**
	 * Runs `task` in one transaction. A nested call uses a savepoint, so an
	 * adapter method can call another one. An error rolls back and is thrown.
	 */
	transaction<T>(task: () => T): T;
	/**
	 * Runs `task` when the changes are on the disk. Use it for a step that a
	 * rollback cannot undo, for example the delete of a file. A rollback drops it.
	 */
	afterCommit(task: () => void): void;
}

/** True for the error of SQLite (SQLITE_FULL) when the phone has no space. */
export const isDiskFull = (error: unknown): boolean =>
	/database or disk is full/i.test(error instanceof Error ? error.message : String(error));

/** SQLite can end a transaction itself, for example on a full disk. Then this has nothing to do. */
function rollBack(driver: SqlDriver, source: string): void {
	try {
		driver.exec(source);
	} catch {
		/* the caller throws the first error, which says what went wrong */
	}
}

/** Makes a SqlDatabase from a driver. The transaction rules are the same for both drivers. */
export function withTransactions(driver: SqlDriver): SqlDatabase {
	let depth = 0;
	let waiting: (() => void)[] = [];

	function transaction<T>(task: () => T): T {
		const isOuter = depth === 0;
		const savepoint = `sp_${depth}`;
		driver.exec(isOuter ? "BEGIN IMMEDIATE" : `SAVEPOINT ${savepoint}`);
		const before = waiting.length;
		depth++;
		let result: T;
		try {
			result = task();
			// A full disk can also stop the commit.
			driver.exec(isOuter ? "COMMIT" : `RELEASE ${savepoint}`);
		} catch (error) {
			waiting.length = before;
			rollBack(driver, isOuter ? "ROLLBACK" : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`);
			throw error;
		} finally {
			depth--;
		}
		if (isOuter) {
			const tasks = waiting;
			waiting = [];
			for (const next of tasks) next();
		}
		return result;
	}

	return {
		exec: (source) => driver.exec(source),
		run: (source, ...params) => driver.run(source, params),
		all: <T>(source: string, ...params: SqlValue[]) => driver.all(source, params) as T[],
		first: <T>(source: string, ...params: SqlValue[]) =>
			(driver.all(source, params)[0] as T | undefined) ?? null,
		transaction,
		afterCommit(task) {
			if (depth === 0) task();
			else waiting.push(task);
		},
	};
}
