/**
 * The practice results of a saved lesson (ADR 0005, S4). The ledger gets them
 * after the save. A phone sends no second request when the hashes agree. Thus a
 * mark is on the disk before the save, and the app completes it after a stop.
 */
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { writeFileAtomicSync } from "../../store/atomic-write.ts";
import { ledgerStamp } from "../../store/practice-reviews.ts";
import { isRemovedDevice } from "../../store/removed-devices.ts";
import { PRACTICE_MARKS_DIR } from "../../store/sync-files.ts";
import { ensurePracticeBackfill } from "../practice.ts";
import { stores } from "../stores.ts";
import { SyncServiceError } from "./answers.ts";
import { runWork, type Place } from "./run-work.ts";
import type { CheckInput, CheckOutput, FamilyState } from "./work.ts";

type Mark = Omit<CheckInput, "newIds">;
const TRIES = 3;
const fileOf = (name: string): string => path.join(/* turbopackIgnore: true */ PRACTICE_MARKS_DIR, `${name}.json`);

/** Gives the file. `endMark` or `dropMark` removes it. */
export function saveMark({ family, carrier, now }: Mark): string {
	fs.mkdirSync(PRACTICE_MARKS_DIR, { recursive: true, mode: 0o700 });
	const file = fileOf(randomUUID());
	writeFileAtomicSync(file, JSON.stringify({ family, carrier, now }), { mode: 0o600 });
	return file;
}
export const dropMark = (file: string): void => fs.rmSync(file, { force: true });

/**
 * The results of the lessons are in the ledger. A version in the Trash gives its
 * results only after a restore. Until then, one mark stays for the lesson and
 * the phone. It goes away with the version.
 */
function endMark(file: string, { family, carrier, now }: Mark, waits: boolean): void {
	// During the read of the lesson, the timer can end the same mark, or a newer mark can take its name.
	if (!fs.existsSync(file) || readMark(file)?.now !== now) return;
	if (!waits) return dropMark(file);
	fs.renameSync(file, fileOf(createHash("sha256").update(`${family}\n${carrier}`).digest("hex")));
}

/**
 * Reads the lesson again, and writes its practice results as after a turn on this
 * computer. A result never comes twice. `file` is the mark of the lesson.
 */
export async function addPracticeLines(input: CheckInput, file: string | null, place?: Place): Promise<FamilyState & { messagesHash: string }> {
	for (let tries = 0; ; tries++) {
		const checked: CheckOutput = await runWork("checkFamily", input, undefined, place);
		if (checked.state !== "ok") throw new SyncServiceError(checked.state);
		if (isRemovedDevice(input.carrier)) throw new SyncServiceError("not-paired");
		const { lines, ledger, waits, state: _state, ...state } = checked;
		// A new line in the ledger can be one of these.
		if (lines.length === 0 || ledgerStamp() === ledger) {
			stores.practiceReviewStore.appendEvents(lines);
			if (file) endMark(file, input, waits);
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

const markFiles = (): string[] =>
	fs.existsSync(PRACTICE_MARKS_DIR) ? fs.readdirSync(/* turbopackIgnore: true */ PRACTICE_MARKS_DIR).filter((name) => name.endsWith(".json")).map((name) => path.join(/* turbopackIgnore: true */ PRACTICE_MARKS_DIR, name)) : [];

/** The learner removed the device, so its results do not come any more. */
export function dropMarksOf(carrier: string): void {
	for (const file of markFiles()) if (readMark(file)?.carrier === carrier) dropMark(file);
}

/** Completes the marks that a stop, an error or the Trash left. A mark that does not work now stays for the next time. It never throws. */
export async function finishPractice(): Promise<void> {
	const failed = (error: unknown) => console.error("[sync] the practice results of a lesson are not in the ledger. The app tries it again later:", error);
	let files: string[] = [];
	try {
		files = markFiles();
		if (files.length > 0) ensurePracticeBackfill(stores.practiceReviewStore, stores.chatStore);
	} catch (error) {
		return failed(error);
	}
	for (const file of files) {
		try {
			const mark = readMark(file);
			if (mark) await addPracticeLines({ ...mark, newIds: [] }, file);
			else dropMark(file);
		} catch (error) {
			failed(error);
		}
	}
}
