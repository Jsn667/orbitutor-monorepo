/**
 * The results of the lessons that are older than the practice ledger (ADR 0003).
 * The sync needs them before it reads or sends the ledger. Each request asks for
 * them, and the server thread does the work. Thus the app remembers the place of
 * the `backfill` line, and it reads only this line again. It does not try a
 * failed write again at once.
 */
import * as fs from "node:fs";
import { parseLedgerText } from "@orbitutor/core/practice-ledger";
import { registryState } from "../../agent/registry-scope.ts";
import { PRACTICE_LEDGER_FILE } from "../../store/practice-reviews.ts";
import { ensurePracticeBackfill } from "../practice.ts";
import { stores } from "../stores.ts";

const RETRY_MS = 60_000;
/** The `backfill` line: its bytes, and where they start in the file. */
interface Marker {
	start: number;
	line: Buffer;
}
interface State {
	marker: Marker | null;
	failed: { error: unknown; at: number } | null;
}
const state = (): State => registryState("__lhSyncOldResults", (): State => ({ marker: null, failed: null }));

function findMarker(): Marker | null {
	const bytes = fs.readFileSync(/* turbopackIgnore: true */ PRACTICE_LEDGER_FILE);
	for (let end = 0, found = bytes.indexOf("backfill"); found !== -1; found = bytes.indexOf("backfill", end)) {
		const start = bytes.lastIndexOf(0x0a, found) + 1;
		end = bytes.indexOf(0x0a, found);
		if (end === -1) end = bytes.length;
		const line = bytes.subarray(start, end);
		if (parseLedgerText(line.toString("utf8")).events[0]?.type === "backfill") return { start, line: Buffer.from(line) };
	}
	return null;
}

/** False also when the file is gone or the app cannot read it. The full read then finds the cause. */
function isStillThere({ start, line }: Marker): boolean {
	let file: number | undefined;
	try {
		file = fs.openSync(/* turbopackIgnore: true */ PRACTICE_LEDGER_FILE, "r");
		const now = Buffer.alloc(line.length);
		return fs.readSync(file, now, 0, line.length, start) === line.length && now.equals(line);
	} catch {
		return false;
	} finally {
		if (file !== undefined) fs.closeSync(file);
	}
}

/** Throws when the ledger cannot change. For one minute, the next calls give the same error with no new read. */
export function addOldResults(now: number = Date.now()): void {
	const known = state();
	const { marker, failed } = known;
	if (marker && isStillThere(marker)) return;
	if (failed && now >= failed.at && now - failed.at < RETRY_MS) throw failed.error;
	known.marker = known.failed = null;
	try {
		ensurePracticeBackfill(stores.practiceReviewStore, stores.chatStore, now);
		known.marker = findMarker();
	} catch (error) {
		known.failed = { error, at: now };
		throw error;
	}
}
