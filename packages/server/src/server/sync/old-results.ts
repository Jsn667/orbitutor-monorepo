/**
 * The results of the lessons that are older than the practice ledger (ADR 0003).
 * The sync needs them before it reads or sends the ledger. Each request asks for
 * them, and the server thread does the work. Thus the app remembers that it is
 * done, and it does not try a failed write again at once.
 */
import * as fs from "node:fs";
import { registryState } from "../../agent/registry-scope.ts";
import { PRACTICE_LEDGER_FILE } from "../../store/practice-reviews.ts";
import { ensurePracticeBackfill } from "../practice.ts";
import { stores } from "../stores.ts";

const RETRY_MS = 60_000;
interface State {
	/** The ledger file that has the results. The file only grows, or a new file replaces it. */
	done: { file: bigint; size: bigint } | null;
	failed: { error: unknown; at: number } | null;
}
const state = (): State => registryState("__lhSyncOldResults", (): State => ({ done: null, failed: null }));
const ledgerFile = () => fs.statSync(/* turbopackIgnore: true */ PRACTICE_LEDGER_FILE, { bigint: true, throwIfNoEntry: false });

/** Throws when the ledger cannot change. For one minute, the next calls give the same error with no new read. */
export function addOldResults(now: number = Date.now()): void {
	const known = state();
	const { done, failed } = known;
	const file = ledgerFile();
	if (done && file && file.ino === done.file && file.size >= done.size) return;
	if (failed && now >= failed.at && now - failed.at < RETRY_MS) throw failed.error;
	known.failed = null;
	try {
		ensurePracticeBackfill(stores.practiceReviewStore, stores.chatStore, now);
		const saved = ledgerFile();
		known.done = saved ? { file: saved.ino, size: saved.size } : null;
	} catch (error) {
		known.failed = { error, at: now };
		throw error;
	}
}
