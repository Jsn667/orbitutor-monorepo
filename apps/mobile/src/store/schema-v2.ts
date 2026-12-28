/**
 * Schema version 2: the stores of the two-way sync (ADR 0005, slice S3).
 *
 * It only adds columns and tables. Thus no old row changes, apart from the rows
 * with the words of a provider. A change number of 0 is "the time is not known".
 * The column `origin` gets a third value, 'synced': the version came in a sync.
 */
import { cleanStoredErrors } from "@orbitutor/core/saved-errors";

import { isDiskFull, type SqlDatabase } from "./sql";

/** Where a line came from: the columns of `Mark` (packages/core/src/sync/budget.ts). */
const MARK = ["carrier TEXT", "relayed INTEGER NOT NULL DEFAULT 0"];
/** The graph lines also have the hash. Null: `graph-hashes.ts` did not calculate it yet. */
const LINE = [...MARK, "send_back INTEGER NOT NULL DEFAULT 0", "hash TEXT"];
const LINE_TABLES = [
	"graph_nodes",
	"graph_chains",
	"graph_checkpoints",
	"graph_coverage",
	"graph_sources",
];
const addColumns = (table: string, columns: readonly string[]): string =>
	columns.map((column) => `ALTER TABLE ${table} ADD COLUMN ${column};`).join("\n");

export const VERSION_2 = `
	${addColumns("chats", [
		// The id of the lesson that this row is another version of. Null: its own id.
		"family_id TEXT",
		// The place of the version in its family.
		"version_seq INTEGER NOT NULL DEFAULT 0",
		...MARK,
		"name_change INTEGER NOT NULL DEFAULT 0",
		"name_by TEXT NOT NULL DEFAULT 'phone'",
		"folder_id TEXT",
		"folder_change INTEGER NOT NULL DEFAULT 0",
		"folder_by TEXT NOT NULL DEFAULT 'phone'",
	])}
	CREATE INDEX chats_family ON chats (family_id);
	${addColumns("image_snapshots", MARK)}
	${LINE_TABLES.map((table) => addColumns(table, LINE)).join("\n")}

	-- The versions that the learner or a sync deleted. The Trash does not travel.
	CREATE TABLE lesson_trash (
		family_id TEXT NOT NULL,
		seq INTEGER NOT NULL,
		-- trashKey of the version, for a notice and a list.
		key TEXT NOT NULL,
		-- Null: the learner did not select "OK" on the notice yet.
		days_left INTEGER,
		-- What only this phone has: the model settings and the unknown fields.
		settings_json TEXT,
		extra_json TEXT,
		json TEXT NOT NULL,
		PRIMARY KEY (family_id, seq)
	);
	-- DeleteRecord as JSON, with heldIds, applied and keepsRest.
	CREATE TABLE delete_records (
		family_id TEXT NOT NULL,
		seq INTEGER NOT NULL,
		json TEXT NOT NULL,
		PRIMARY KEY (family_id, seq)
	);
	CREATE TABLE other_texts (
		family_id TEXT NOT NULL,
		seq INTEGER NOT NULL,
		json TEXT NOT NULL,
		PRIMARY KEY (family_id, seq)
	);
	CREATE TABLE folders (seq INTEGER PRIMARY KEY, json TEXT NOT NULL);
	CREATE TABLE note_places (seq INTEGER PRIMARY KEY, json TEXT NOT NULL);
	CREATE TABLE practice_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, carrier TEXT, json TEXT NOT NULL);
	-- The ideas, arguments and notes that a computer removed.
	CREATE TABLE graph_trash (
		seq INTEGER PRIMARY KEY AUTOINCREMENT,
		computer_id TEXT NOT NULL,
		kind TEXT NOT NULL,
		days_left INTEGER,
		json TEXT NOT NULL
	);
	-- What the phone keeps for each computer. It goes away with the computer.
	CREATE TABLE removal_lists (computer_id TEXT PRIMARY KEY, json TEXT NOT NULL);
	CREATE TABLE graph_states (
		computer_id TEXT PRIMARY KEY,
		json TEXT NOT NULL,
		-- On how many days the phone refused a time while the graph of the computer stayed the same.
		early_days INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE settled_hashes (
		computer_id TEXT NOT NULL,
		record TEXT NOT NULL,
		json TEXT NOT NULL,
		PRIMARY KEY (computer_id, record)
	);
	-- The old pages of the file can still have the words of a provider.
	INSERT OR REPLACE INTO meta (key, value) VALUES ('old_pages_tries', '3');
	`;

/** A JSON text after a change of its value. A broken text stays as it is. */
function changed(json: string, change: (value: never) => unknown): string {
	let value: unknown;
	try {
		value = JSON.parse(json);
	} catch {
		return json;
	}
	if (typeof value !== "object" || value === null) return json;
	return JSON.stringify(change(value as never));
}

/** A saved message without the words of a provider. */
export function cleanMessageText(role: string, json: string): string {
	const canHaveIt =
		role === "assistant"
			? json.includes('"errorMessage"') || json.includes('"diagnostics"')
			: role === "custom" && json.includes('"result"');
	if (!canHaveIt) return json;
	return changed(json, (message) => (cleanStoredErrors({ messages: [message] }), message));
}

/** The side chats of a lesson without the words of a provider. */
export const cleanSideChatText = (json: string): string =>
	json.includes('"error"')
		? changed(json, (sideChats) => (cleanStoredErrors({ sideChats }), sideChats))
		: json;

/** A job without the words of a provider. */
export const cleanJobText = (json: string): string => changed(json, cleanStoredErrors);

/** Each old text that can have the words of a provider goes through the rules one time. */
export function cleanOldRows(db: SqlDatabase): void {
	const clean = (table: string, column: string, where: string, rule: (json: string) => string) => {
		// Only the ids first: all texts together can be too large for the memory of a phone.
		for (const { id } of db.all<{ id: number }>(
			`SELECT rowid AS id FROM ${table} WHERE ${where}`,
		)) {
			const { json } = db.first<{ json: string }>(
				`SELECT ${column} AS json FROM ${table} WHERE rowid = ?`,
				id,
			)!;
			const next = rule(json);
			if (next !== json) db.run(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`, next, id);
		}
	};
	for (const role of ["assistant", "custom"])
		clean("messages", "json", `role = '${role}'`, (json) => cleanMessageText(role, json));
	clean("chats", "side_chats_json", "side_chats_json IS NOT NULL", cleanSideChatText);
	clean("jobs", "json", "1", cleanJobText);
}

/**
 * Writes the file again one time, because a changed text can stay on an old
 * page. The lessons are safe without this step, so a failure does not stop the
 * store. The count is for a phone that stops the app during the step: after
 * three tries, the app does not try again. The old pages then stay until SQLite
 * uses them for new data.
 *
 * It stops the app for some seconds with a large store. Call it after the first screen.
 */
export function eraseOldPages(db: SqlDatabase): void {
	const row = db.first<{ value: string }>("SELECT value FROM meta WHERE key = 'old_pages_tries'");
	const tries = Number(row?.value ?? 0);
	if (tries <= 0) return;
	const save = (value: number) =>
		db.run("UPDATE meta SET value = ? WHERE key = 'old_pages_tries'", String(value));
	try {
		save(tries - 1);
	} catch {
		return; // a full disk: the next start tries again
	}
	try {
		// The app builds SQLite with its temporary files in memory. A large store needs a file.
		db.exec("PRAGMA temp_store = FILE");
		try {
			db.exec("VACUUM");
		} finally {
			db.exec("PRAGMA temp_store = DEFAULT");
		}
		db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
		db.run("DELETE FROM meta WHERE key = 'old_pages_tries'");
	} catch (error) {
		if (!isDiskFull(error)) return;
		// The next start can have more space, so this is not a try.
		try {
			save(tries);
		} catch {
			/* the next start has one try less */
		}
	} finally {
		// A step that stopped can leave a WAL file with the size of the store.
		try {
			db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
		} catch {
			/* SQLite does it again at a later write */
		}
	}
}
