/**
 * How much data the other devices sent (ADR 0005, section 9):
 * `<dataDir>/sync/received.json`. The limits of a phone for one day and in total
 * need it, also after a restart and after a new pairing.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { comparedOf, isStartOf, type SyncFamily, type SyncVersion } from "@orbitutor/core/sync/index";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { SYNC_DIR } from "./sync-files.ts";

const MB = 1024 * 1024;
export const STORE_LIMITS = Object.freeze({
	/** One family with its Trash. */
	familyBytes: 200 * MB,
	/** The new data of all phones. */
	dayBytes: 2 * 1024 * MB,
	totalBytes: 10 * 1024 * MB,
	totalLessons: 10_000,
	/** The new delete records of all phones in one day. */
	dayDeletes: 5_000,
	/** The lessons that this computer knows only from delete records of one phone. */
	strangeFamilies: 2_000,
});

const RECEIVED_FILE = path.join(/* turbopackIgnore: true */ SYNC_DIR, "received.json");
const HOUR_MS = 60 * 60 * 1000;
interface Received {
	bytes: number;
	lessons: number;
	/** The bytes of each hour, for the last 24 hours. */
	hours: { at: number; bytes: number; deletes?: number }[];
}
export interface ReceivedTotals {
	dayBytes: number;
	totalBytes: number;
	totalLessons: number;
	dayDeletes: number;
}

function read(): Received {
	try {
		const saved = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ RECEIVED_FILE, "utf8")) as Partial<Received> | null;
		if (typeof saved?.bytes === "number" && typeof saved.lessons === "number" && Array.isArray(saved.hours)) return saved as Received;
		console.error("[sync] the numbers of the received data are damaged. The app counts from 0.");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("[sync] the numbers of the received data cannot be read. The app counts from 0.");
	}
	return { bytes: 0, lessons: 0, hours: [] };
}
/** An hour in the future counts too: a clock that goes back must not give a phone more place. */
const lastDay = ({ hours }: Received, now: number) => hours.filter((hour) => hour.at > now - 24 * HOUR_MS);

export function receivedTotals(now = Date.now()): ReceivedTotals {
	const saved = read();
	const sum = (value: (hour: Received["hours"][number]) => number) => lastDay(saved, now).reduce((all, hour) => all + value(hour), 0);
	return { dayBytes: sum((hour) => hour.bytes), totalBytes: saved.bytes, totalLessons: saved.lessons, dayDeletes: sum((hour) => hour.deletes ?? 0) };
}

/** How much larger a merge makes a family. */
export interface Growth {
	bytes: number;
	lessons: number;
	/** New delete records. */
	deletes: number;
}
/** The limit that has no place for the growth, or null. A request with no new data always passes. */
export function limitFor(growth: Growth, now = Date.now()): "day" | "total" | null {
	const { dayBytes, totalBytes, totalLessons, dayDeletes } = receivedTotals(now);
	const isOver = (added: number, known: number, limit: number) => added > 0 && known + added > limit;
	if (isOver(growth.bytes, totalBytes, STORE_LIMITS.totalBytes) || isOver(growth.lessons, totalLessons, STORE_LIMITS.totalLessons)) return "total";
	return isOver(growth.bytes, dayBytes, STORE_LIMITS.dayBytes) || isOver(growth.deletes, dayDeletes, STORE_LIMITS.dayDeletes) ? "day" : null;
}

/** No code changes a saved version or record in place, so its size belongs to the object. */
const sizes = new WeakMap<object, number>();
function sizeOf(value: object): number {
	let size = sizes.get(value);
	if (size === undefined) sizes.set(value, (size = Buffer.byteLength(JSON.stringify(value), "utf8")));
	return size;
}
/** All parts of a family. Each part has its own text, because one text for all can be too long for JavaScript. */
export const familySize = (family: SyncFamily | null): number =>
	!family ? 0 : [...family.versions, ...family.trash.map((entry) => entry.version), ...family.deletes, ...family.otherTexts].reduce((sum, item) => sum + sizeOf(item), 0);
const isLesson = (family: SyncFamily | null): boolean => family !== null && family.versions.length + family.trash.length > 0;

/**
 * How much a merge makes the family larger: versions, side chats, delete
 * records, also the ones of unknown lessons, and other texts. New messages in a
 * lesson of the learner count too.
 */
export const growthOf = (before: SyncFamily | null, after: SyncFamily): Growth => ({
	bytes: Math.max(0, familySize(after) - familySize(before)),
	lessons: !isLesson(before) && isLesson(after) ? 1 : 0,
	deletes: Math.max(0, after.deletes.length - (before?.deletes.length ?? 0)),
});

/**
 * Counts the growth. Call it before the save: with a full disk, no data comes in
 * that does not count. `takesBack` is for a save that did not work.
 */
export function countGrowth({ bytes, lessons, deletes }: Growth, now = Date.now(), takesBack = false): void {
	if (bytes === 0 && lessons === 0 && deletes === 0) return;
	const sign = takesBack ? -1 : 1;
	const add = (value: number, more: number) => Math.max(0, value + sign * more);
	const saved = read();
	const at = Math.floor(now / HOUR_MS) * HOUR_MS;
	const hours = lastDay(saved, now);
	const known = hours.find((hour) => hour.at === at) ?? { at, bytes: 0 };
	const hour = { at, bytes: add(known.bytes, bytes), deletes: add(known.deletes ?? 0, deletes) };
	const next: Received = { bytes: add(saved.bytes, bytes), lessons: add(saved.lessons, lessons), hours: [...hours.filter((other) => other.at !== at), hour] };
	fs.mkdirSync(/* turbopackIgnore: true */ SYNC_DIR, { recursive: true, mode: 0o700 });
	writeFileAtomicSync(RECEIVED_FILE, JSON.stringify(next), { mode: 0o600 });
}
export const countReceived = (before: SyncFamily | null, after: SyncFamily, now = Date.now()): void => countGrowth(growthOf(before, after), now);

/**
 * The received versions that fit in the limit of a family. Call it before
 * `mergeFamily`. A version that only continues a known one costs its new
 * messages. Each other one costs a complete new file. The versions of the
 * learner always count, but this never refuses one of them.
 */
export function versionsThatFit(mine: SyncFamily | null, received: readonly SyncVersion[], limit = STORE_LIMITS.familyBytes): { versions: SyncVersion[]; full: number } {
	const known = [...(mine?.versions ?? []), ...(mine?.trash ?? []).map((entry) => entry.version)];
	const lists = known.map((version) => comparedOf(version.messages));
	let size = familySize(mine);
	const versions = received.filter((version) => {
		const whole = comparedOf(version.messages);
		if (lists.some((list) => isStartOf(whole, list))) return true;
		const start = Math.max(0, ...lists.filter((list) => isStartOf(list, whole)).map((list) => list.core));
		const cost = start === 0 ? sizeOf(version) : sizeOf(version.messages.slice(start));
		if (size + cost > limit) return false;
		size += cost;
		lists.push(whole);
		return true;
	});
	return { versions, full: received.length - versions.length };
}
