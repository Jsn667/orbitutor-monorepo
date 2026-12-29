/** The lessons of the sync (ADR 0005, section 1): one lesson from a phone, and one to a phone. */
import * as fs from "node:fs";
import { PATHS } from "#server/config.ts";
import { acceptsFamilyId } from "@orbitutor/core/sync/index";
import { registryState } from "../../agent/registry-scope.ts";
import { readyFolder, removeReady } from "../../store/sync-commit.ts";
import type { MergeAnswer } from "../../store/sync-prepare.ts";
import { ledgerStamp } from "../../store/practice-reviews.ts";
import { removePicture } from "../../store/sync-pictures.ts";
import { limitFor } from "../../store/sync-received.ts";
import { forgetChat } from "../chat-memory.ts";
import { ensurePracticeBackfill } from "../practice.ts";
import { stores } from "../stores.ts";
import { SyncServiceError } from "./answers.ts";
import { isLessonBusy } from "./busy.ts";
import { SERVICE_LIMITS } from "./limits.ts";
import { runWork } from "./run-work.ts";
import type { CheckOutput, FamilyState, ReceiveOutput } from "./work.ts";

const recordsOf = (family: string): string[] => stores.syncStore.lessonFinder()(family);

/** Throws when the id cannot be the one of a lesson. */
export function checkFamilyId(family: string): void {
	if (!acceptsFamilyId(family, stores.syncStore.knowsFamily)) throw new SyncServiceError("bad-id");
}

/** The times of the last requests for each lesson. A small request for a large lesson needs much work. */
const requests = () => registryState("__lhSyncRequests", () => new Map<string, number[]>());
export function countRequest(family: string, now = Date.now()): void {
	const all = requests();
	const isNew = (time: number) => Math.abs(now - time) < SERVICE_LIMITS.lessonRequestsMs;
	if (all.size > 1_000) for (const [id, times] of all) if (!times.some(isNew)) all.delete(id);
	const times = (all.get(family) ?? []).filter(isNew);
	if (times.length >= SERVICE_LIMITS.lessonRequests) throw new SyncServiceError("try-later");
	all.set(family, [...times, now]);
}

/** The sync keeps free place for the work of the learner. */
export function checkFreePlace(): void {
	fs.mkdirSync(PATHS.data, { recursive: true });
	const { bavail, bsize } = fs.statfsSync(PATHS.data);
	if (bavail * bsize < SERVICE_LIMITS.freeBytes) throw new SyncServiceError("disk-full");
}

export interface LessonAnswer extends MergeAnswer, FamilyState {
	/** The hash of the new messages, as they are on the disk. */
	messagesHash: string;
}

const TRIES = 3;
type Ready = Extract<ReceiveOutput, { state: "ready" }>;

/**
 * Takes one lesson from a phone. A worker reads, merges and prepares the files.
 * Then the server checks that nothing runs in the lesson, and gives the files
 * their names. These two steps have no `await` between them. After that, only
 * the practice results are read. Nothing else starts.
 */
export async function receiveLesson(family: string, body: Uint8Array, device: string): Promise<LessonAnswer> {
	const now = Date.now();
	const checkBusy = () => {
		if (isLessonBusy(recordsOf(family))) throw new SyncServiceError("lesson-busy");
	};
	// The old lessons of this computer first. Else their results look like results from the phone.
	ensurePracticeBackfill(stores.practiceReviewStore, stores.chatStore);
	for (let tries = 0; tries < TRIES; tries++) {
		checkBusy();
		const folder = readyFolder();
		try {
			const prepared = await runWork("receive", { family, body, carrier: device, now, folder });
			if (prepared.state === "pending") {
				// An error stopped an earlier write of this lesson. The new one needs its end.
				checkBusy();
				stores.syncStore.recoverFamilies((recordId) => isLessonBusy([recordId]));
				continue;
			}
			if (prepared.state !== "ready") throw refusalOf(prepared);
			checkBusy();
			if (!save(prepared, now)) continue;
			const known = new Set(prepared.answer.knownIds);
			const newIds = (prepared.messageIds ?? []).filter((id) => !known.has(id));
			return { ...prepared.answer, ...(await addPracticeLines(() => runWork("checkFamily", { family, newIds, carrier: device, now }))) };
		} finally {
			removeReady(folder);
		}
	}
	throw new SyncServiceError("lesson-busy");
}

function refusalOf(prepared: Exclude<ReceiveOutput, Ready>): SyncServiceError {
	if (prepared.state === "images-missing") return new SyncServiceError("images-missing", { missing: prepared.missing });
	if (prepared.state === "pending") return new SyncServiceError("lesson-busy");
	if (prepared.state !== "refused") return new SyncServiceError(prepared.state);
	const { reason } = prepared;
	return new SyncServiceError(reason === "too-large" || reason === "too-many" ? "too-large" : "bad-body", { reason });
}

/** The limits come before the save. False: the lesson changed after the preparation. */
function save({ write, growth, pictures }: Ready, now: number): boolean {
	const limit = limitFor(growth, now);
	if (limit) throw new SyncServiceError(`${limit}-limit`);
	if (!stores.syncStore.commitLesson(write, growth, now)) return false;
	// The memory of the server can have an old failure of a lesson that has another version now.
	for (const id of [...write.records.map((record) => record.id), ...write.removed]) forgetChat(id);
	for (const id of pictures) removePicture(id);
	return true;
}

/**
 * Writes the practice results of the lesson, as after a turn on this computer.
 * A stop before it loses nothing: the phone repeats the request.
 */
async function addPracticeLines(check: () => Promise<CheckOutput>): Promise<FamilyState & { messagesHash: string }> {
	for (let tries = 0; ; tries++) {
		const checked = await check();
		if (checked.state !== "ok") throw new SyncServiceError(checked.state);
		const { lines, ledger, state: _state, ...state } = checked;
		// A new line in the ledger can be one of these.
		const isCurrent = lines.length === 0 || ledgerStamp() === ledger;
		if (isCurrent) {
			stores.practiceReviewStore.appendEvents(lines);
			return state;
		}
		if (tries === TRIES) throw new SyncServiceError("lesson-busy");
	}
}
