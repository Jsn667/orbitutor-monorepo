/**
 * PracticeReviewStore — the desktop adapter: the review ledger of spaced
 * practice as one JSON line for each event in
 * <dataDir>/practice/reviews.jsonl (ADR 0003, core/ports.ts). Append-only,
 * sync fs, no awaits: a read-check-append section in the practice service
 * cannot interleave with another one in this process.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "#server/config.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import type { PracticeReviewStore } from "@orbitutor/core/ports";
import { parseLedgerText, serializePracticeEvent, type PracticeEvent } from "@orbitutor/core/practice-ledger";

/** The ledger file. */
export const PRACTICE_LEDGER_FILE = path.join(/* turbopackIgnore: true */ PATHS.data, "practice", "reviews.jsonl");

function readEvents(): PracticeEvent[] {
	let text: string;
	try {
		text = fs.readFileSync(PRACTICE_LEDGER_FILE, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	const { events, brokenLines } = parseLedgerText(text);
	if (brokenLines > 0) console.warn(`[practice] skipped ${brokenLines} broken line(s) in ${PRACTICE_LEDGER_FILE}`);
	return events;
}

/** True when the file exists, is not empty and does not end with a line end
 *  (a write was cut): the next append must start a new line. */
function endsInsideLine(): boolean {
	let fd: number;
	try {
		fd = fs.openSync(PRACTICE_LEDGER_FILE, "r");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
	try {
		const size = fs.fstatSync(fd).size;
		if (size === 0) return false;
		const last = Buffer.alloc(1);
		fs.readSync(fd, last, 0, 1, size - 1);
		return last[0] !== 0x0a;
	} finally {
		fs.closeSync(fd);
	}
}

function appendEvents(events: readonly PracticeEvent[]): void {
	if (events.length === 0) return;
	fs.mkdirSync(path.dirname(PRACTICE_LEDGER_FILE), { recursive: true });
	const lines = events.map((event) => `${serializePracticeEvent(event)}\n`).join("");
	fs.appendFileSync(PRACTICE_LEDGER_FILE, endsInsideLine() ? `\n${lines}` : lines, { mode: 0o600 });
}

/** Removes the lines of a device. Each other line stays as it is, also a broken one. */
export function forgetPracticeLines(device: string): void {
	let text: string;
	try {
		text = fs.readFileSync(PRACTICE_LEDGER_FILE, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	}
	const isFrom = (line: string) => {
		const [event] = parseLedgerText(line).events;
		return event !== undefined && event.type !== "backfill" && event.device === device;
	};
	const kept = text.split("\n").filter((line) => !isFrom(line)).join("\n");
	if (kept !== text) writeFileAtomicSync(PRACTICE_LEDGER_FILE, kept, { mode: 0o600 });
	removeLeftoverTemps(PRACTICE_LEDGER_FILE);
}

/** Changes with each write of the ledger. */
export function ledgerStamp(): string {
	const stat = fs.statSync(/* turbopackIgnore: true */ PRACTICE_LEDGER_FILE, { bigint: true, throwIfNoEntry: false });
	return stat ? `${stat.ino}:${stat.size}:${stat.mtimeNs}` : "";
}

export const practiceReviewStore: PracticeReviewStore = { readEvents, appendEvents };
