/**
 * The practice results of a saved lesson (ADR 0005, S4). The ledger gets them
 * after the save. A phone sends no second request when the hashes agree. Thus a
 * mark is on the disk before the save, and the app completes it after a stop.
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "#server/config.ts";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import { ledgerStamp } from "../../store/practice-reviews.ts";
import { ensurePracticeBackfill } from "../practice.ts";
import { stores } from "../stores.ts";
import { SyncServiceError } from "./answers.ts";
import { runWork, type Place } from "./run-work.ts";
import type { CheckInput, CheckOutput, FamilyState } from "./work.ts";

type Mark = Omit<CheckInput, "newIds">;
const FOLDER = path.join(/* turbopackIgnore: true */ PATHS.data, "sync", "practice");
const TRIES = 3;

/** Gives the file. `dropMark` removes it after the results are in the ledger. */
export function saveMark({ family, carrier, now }: Mark): string {
	fs.mkdirSync(FOLDER, { recursive: true, mode: 0o700 });
	const file = path.join(/* turbopackIgnore: true */ FOLDER, `${randomUUID()}.json`);
	writeFileAtomicSync(file, JSON.stringify({ family, carrier, now }), { mode: 0o600 });
	return file;
}
export const dropMark = (file: string): void => fs.rmSync(file, { force: true });

/** Reads the lesson again, and writes its practice results as after a turn on this computer. A result never comes twice. */
export async function addPracticeLines(input: CheckInput, place?: Place): Promise<FamilyState & { messagesHash: string }> {
	for (let tries = 0; ; tries++) {
		const checked: CheckOutput = await runWork("checkFamily", input, undefined, place);
		if (checked.state !== "ok") throw new SyncServiceError(checked.state);
		const { lines, ledger, state: _state, ...state } = checked;
		// A new line in the ledger can be one of these.
		if (lines.length === 0 || ledgerStamp() === ledger) {
			stores.practiceReviewStore.appendEvents(lines);
			return state;
		}
		if (tries === TRIES) throw new SyncServiceError("lesson-busy");
	}
}

function readMark(file: string): Mark | null {
	try {
		const { family, carrier, now } = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as Partial<Mark>;
		return typeof family === "string" && typeof carrier === "string" && typeof now === "number" ? { family, carrier, now } : null;
	} catch (error) {
		if (error instanceof SyntaxError) return null;
		throw error;
	}
}

/** Completes the marks that a stop or an error left. A mark that does not work now stays for the next time. */
export async function finishPractice(): Promise<void> {
	const names = fs.existsSync(FOLDER) ? fs.readdirSync(/* turbopackIgnore: true */ FOLDER).filter((name) => name.endsWith(".json")) : [];
	if (names.length > 0) ensurePracticeBackfill(stores.practiceReviewStore, stores.chatStore);
	for (const name of names) {
		const file = path.join(/* turbopackIgnore: true */ FOLDER, name);
		try {
			const mark = readMark(file);
			if (mark) await addPracticeLines({ ...mark, newIds: [] });
			dropMark(file);
		} catch (error) {
			console.error("[sync] the practice results of a lesson are not in the ledger. The app tries it again later:", error);
		}
	}
}
