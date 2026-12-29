/**
 * The days of the Trash (ADR 0005, section 4): `<dataDir>/sync/days.json`. It
 * has one number, which grows by 1 on each day of use. A version in the Trash
 * keeps the number at which it ends (`until`). Thus a day writes only this small
 * file, also when the Trash is large.
 *
 * Without this file, the app starts at the lowest number that is possible for
 * the versions in the Trash. Thus no version leaves the Trash too early.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { isNewTrashDay, SYNC_LIMITS } from "@orbitutor/core/sync/index";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import { familyFileIds, readHead, SYNC_DIR, type SavedEntry } from "./sync-files.ts";

const DAYS_FILE = path.join(/* turbopackIgnore: true */ SYNC_DIR, "days.json");
export interface TrashDays {
	count: number;
	/** The last day that counted ("YYYY-MM-DD", local). */
	countedOn: string | null;
}

/** The local calendar day, for the days of the Trash. */
export function localDay(now = new Date()): string {
	const two = (value: number) => String(value).padStart(2, "0");
	return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

export function readDays(): TrashDays {
	try {
		const saved = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ DAYS_FILE, "utf8")) as Partial<TrashDays> | null;
		if (Number.isSafeInteger(saved?.count) && (saved!.countedOn === null || typeof saved!.countedOn === "string")) return saved as TrashDays;
		console.error("[sync] the days of the Trash are damaged. The app counts again, and nothing leaves the Trash too early.");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("[sync] the days of the Trash cannot be read. The app counts again, and nothing leaves the Trash too early.");
	}
	let last = 0;
	for (const id of familyFileIds()) {
		const read = readHead(id);
		if (read.state === "ok") for (const entry of read.head.trash) last = Math.max(last, entry.until ?? 0);
	}
	return { count: Math.max(0, last - SYNC_LIMITS.trashDays), countedOn: null };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dayAfter = (day: string): string => new Date(Date.parse(day) + DAY_MS).toISOString().slice(0, 10);

/**
 * Counts `today` one time. A day before the last one does not count. When the
 * last day is more than one day later than today, the clock was wrong. Then the
 * count goes on from today, and today does not count. One day is no fault: the
 * learner can travel to the west, and the same day must not count again.
 */
export function countDay(today: string): TrashDays {
	const days = readDays();
	const wasWrong = days.countedOn !== null && days.countedOn > dayAfter(today);
	if (!wasWrong && !isNewTrashDay(today, days.countedOn)) return days;
	const next = { count: days.count + (wasWrong ? 0 : 1), countedOn: today };
	fs.mkdirSync(/* turbopackIgnore: true */ SYNC_DIR, { recursive: true, mode: 0o700 });
	writeFileAtomicSync(DAYS_FILE, JSON.stringify(next), { mode: 0o600 });
	removeLeftoverTemps(DAYS_FILE);
	return next;
}

/** The days that are left. Null: the learner did not select "OK" on the notice yet. */
export function daysLeftOf(entry: SavedEntry, days: TrashDays): number | null {
	return entry.until === null ? null : Math.min(Math.max(0, entry.until - days.count), SYNC_LIMITS.trashDays);
}
