/**
 * Crash-safe file replacement for the store adapters (#403).
 *
 * writeFileAtomicSync(file, text) writes a temp beside the target, fsyncs it,
 * and renames it over the target. On this path readers see the old bytes or
 * the complete new bytes. Callers keep building the exact bytes and keep
 * their own mkdirSync. Previously in-place writers explicitly opt into the
 * Windows compatibility fallback; previously atomic writers do not.
 *
 *   writeFileAtomicSync(file, JSON.stringify(record, null, "\t"));
 *   writeFileAtomicSync(AUTH_FILE, text, { mode: 0o600 }); // secrets
 *   removeLeftoverTemps(file); // after deleting `file`
 *
 * Limits:
 *  - The rename path protects against process interruption during writes.
 *    The folder is not fsynced: this is not a power-loss durability guarantee.
 *    A caller that then removes another copy of the data calls syncFolder.
 *  - No locking: two writers of one file still race, and the last one wins.
 *  - Windows refuses to rename over files another process holds open
 *    (antivirus, the Search indexer, backup tools). The rename is retried for
 *    about 100 ms, blocking the thread. If still held, only callers with
 *    allowInPlaceFallback save in place (the pre-#403 interruption risk),
 *    and never through a symlink.
 *    The fsynced temp stays until that write lands, and is kept if it fails
 *    midway. Other callers throw, leaving the old file untouched.
 *  - Rename replaces the named path, including a symlink, not its referent.
 *  - Crashes can leave `<file>.tmp-<uuid>` beside the target. Store listings
 *    only read names ending in .json or .md, so they skip it.
 *  - New files get `mode` (default 0o666 minus umask), not the old file's.
 */

import fs from "node:fs"; // default import on purpose: tests patch fs.renameSync on this object, namespace imports would not see it
import path from "node:path";
import { randomUUID } from "node:crypto";

const TEMP_MARKER = ".tmp-";
const RENAME_RETRY_MS = 100;

/** One text, or the parts of a large file one after the other. A JavaScript text has a maximum length. */
function writeParts(fd: number, text: string | readonly (string | Uint8Array)[]): void {
	for (const part of typeof text === "string" ? [text] : text) fs.writeFileSync(fd, part, "utf-8");
}

/** Replace `file` with `text` (UTF-8). Throws on failure, with the old file
 *  untouched, except when the in-place fallback fails midway: then the temp
 *  file beside it keeps the complete new bytes. */
export function writeFileAtomicSync(file: string, text: string | readonly (string | Uint8Array)[], options?: { mode?: number; allowInPlaceFallback?: boolean }): void {
	const tmp = `${file}${TEMP_MARKER}${randomUUID()}`;
	let target: number;
	try {
		const fd = fs.openSync(tmp, "wx", options?.mode ?? 0o666);
		try {
			if (options?.mode !== undefined) fs.fchmodSync(fd, options.mode); // umask may have cleared bits of the create mode
			writeParts(fd, text);
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
		// `file` goes to renameSync exactly as given: test fault hooks match on it.
		if (renameRetryingSync(tmp, file, options?.allowInPlaceFallback ?? false)) return;
		target = fs.openSync(file, "w"); // held past the retry: save in place, as before #403
	} catch (error) {
		removeTemp(tmp); // the target was not touched
		throw error;
	}
	try {
		writeParts(target, text); // if this fails, the temp is kept: it is the only complete copy
	} finally {
		fs.closeSync(target);
	}
	console.warn(`[store] ${file} is held open by another program; saved it in place`);
	removeTemp(tmp);
}

/** The new content of a file: its text, or a complete file that a worker wrote (`writeReadyFile`). */
export type NewFile = { parts: () => readonly (string | Uint8Array)[] } | { ready: string };
/** Writes a complete new file to the disk. `putFileSync` gives it its place later. */
export function writeReadyFile(file: string, parts: readonly (string | Uint8Array)[], mode = 0o600): void {
	const fd = fs.openSync(file, "wx", mode);
	try {
		writeParts(fd, parts);
		fs.fsyncSync(fd);
	} finally {
		fs.closeSync(fd);
	}
}
/** Puts new content in the place of `file`. It never writes directly into the file. A ready file must be on the same disk. */
export function putFileSync(file: string, content: NewFile, options?: { mode?: number }): void {
	if ("parts" in content) return writeFileAtomicSync(file, content.parts(), options);
	renameRetryingSync(content.ready, file, false);
}

/** Makes the names in a folder safe against a power loss. Call it between the
 *  write of a new copy and the delete of the old one. Windows and some network
 *  disks cannot do it. */
export function syncFolder(folder: string): void {
	if (process.platform === "win32") return;
	const fd = fs.openSync(folder, "r");
	try {
		fs.fsyncSync(fd);
	} catch (error) {
		if (!["EINVAL", "ENOTSUP", "EOPNOTSUPP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
	} finally {
		fs.closeSync(fd);
	}
}

/** Delete temp files that crashes left beside `file`. Call it after deleting `file`,
 *  or leftovers would keep the deleted record's newest bytes on disk. */
export function removeLeftoverTemps(file: string): void {
	removeTemps(path.dirname(file), (name) => name.startsWith(`${path.basename(file)}${TEMP_MARKER}`));
}
/** The same for all files of a folder, with one read of the folder. */
export const removeLeftoverTempsIn = (folder: string): void => removeTemps(folder, (name) => name.includes(TEMP_MARKER));

function removeTemps(folder: string, isTemp: (name: string) => boolean): void {
	let names: string[];
	try {
		names = fs.readdirSync(folder);
	} catch (error) {
		// No folder means no leftovers. Anything else is reported, not thrown:
		// the record itself is already deleted.
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[store] could not look for temp files in ${folder}:`, error);
		return;
	}
	for (const name of names) if (isTemp(name)) removeTemp(path.join(folder, name));
}

/** True when the rename landed. False only when the caller allows the
 *  Windows compatibility fallback and sharing violations outlast the retry. */
function renameRetryingSync(tmp: string, file: string, allowInPlaceFallback: boolean): boolean {
	const deadline = Date.now() + RENAME_RETRY_MS;
	for (let delay = 5; ; delay = Math.min(delay * 2, 40)) {
		try {
			fs.renameSync(tmp, file);
			return true;
		} catch (error) {
			if (!isSharingViolation(error, file)) throw error;
			if (Date.now() >= deadline) {
				// Opening a symlink with "w" would truncate its referent instead of
				// replacing the named path. Retrying may succeed; fallback must not.
				if (allowInPlaceFallback && !fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
				throw error;
			}
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay); // sleep without spinning
		}
	}
}

/** Windows rename errors that held handles explain (on the target, or on
 *  the fresh temp file when scanners open it). Read-only files or folders
 *  at the target fail the same way, but waiting can't fix those. */
function isSharingViolation(error: unknown, file: string): boolean {
	const code = (error as NodeJS.ErrnoException).code;
	if (process.platform !== "win32" || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) return false;
	let stat: fs.Stats | undefined;
	try {
		stat = fs.statSync(file, { throwIfNoEntry: false });
	} catch {
		return false; // can't tell: report the rename error itself
	}
	if (!stat) return true; // no target yet: the handle is on the temp file
	return stat.isFile() && (stat.mode & 0o200) !== 0;
}

function removeTemp(tmp: string): void {
	try {
		fs.unlinkSync(tmp); // not rmSync: on Node 25 for Windows it silently skips paths with non-ASCII characters
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[store] could not remove temp file ${tmp}:`, error); // harmless: listings skip it
	}
}
