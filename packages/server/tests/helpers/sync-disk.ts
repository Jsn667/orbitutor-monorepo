/** Real files with faults, for the store tests of the sync: a stop of the app
 *  after each change of a file, and a disk that is full. */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

/** The functions that change a file. The stores use only these. */
const WRITERS = ["writeFileSync", "renameSync", "unlinkSync", "rmSync", "mkdirSync", "copyFileSync", "appendFileSync", "truncateSync"] as const;
type Writer = (typeof WRITERS)[number];
type AnyFunction = (...args: unknown[]) => unknown;
const disk = fs as unknown as Record<Writer, AnyFunction>;

export class Stop extends Error {}

function withWriters<T>(replace: (name: Writer, real: AnyFunction) => AnyFunction, work: () => T): T {
	const real = Object.fromEntries(WRITERS.map((name) => [name, disk[name]])) as Record<Writer, AnyFunction>;
	for (const name of WRITERS) disk[name] = replace(name, real[name].bind(fs));
	syncBuiltinESMExports();
	const { warn, error } = console;
	console.warn = console.error = () => undefined;
	try {
		return work();
	} finally {
		Object.assign(disk, real);
		syncBuiltinESMExports();
		Object.assign(console, { warn, error });
	}
}

/**
 * Runs `work` and stops the app after `allowed` changes. After the stop, no
 * change reaches the disk, so no `catch` and no `finally` can repair something.
 * With `half`, a stopped write leaves the first half of its text.
 * Gives true when the work ended before the stop.
 */
export function stopAfter(allowed: number, work: () => void, half = false): boolean {
	let left = allowed;
	let stopped = false;
	withWriters((name, real) => (...args) => {
		if (stopped || left === 0) {
			if (half && !stopped && name === "writeFileSync") {
				const data = Buffer.from(args[1] as string | Uint8Array);
				real(args[0], data.subarray(0, data.length >> 1));
			}
			stopped = true;
			throw new Stop(`stopped at ${name}`);
		}
		left--;
		return real(...args);
	}, () => {
		try {
			work();
		} catch (error) {
			if (!stopped) throw error;
		}
	});
	return !stopped;
}

/** `isBad` selects the changes that fail with this code of the system. */
export function withDiskError<T>(code: string, isBad: (name: Writer, file: string) => boolean, work: () => T): T {
	return withWriters((name, real) => (...args) => {
		// For a rename, the target is the file that counts.
		if (isBad(name, String(name === "renameSync" ? args[1] : args[0]))) throw Object.assign(new Error(`${code}: synthetic`), { code });
		return real(...args);
	}, work);
}

/** The tests make many thousand writes. The disk is not part of them, and `sync-delete.test.ts` checks when the app calls it. */
export function withoutDiskSync(): void {
	fs.fsyncSync = () => undefined;
	syncBuiltinESMExports();
}
