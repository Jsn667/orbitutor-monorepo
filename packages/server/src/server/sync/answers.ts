/**
 * The errors of the sync service. Each one has a fixed code and a fixed text. No
 * answer has the text of an error, a path or a text of the learner.
 */
import type { RefusalCode } from "@orbitutor/core/sync/index";

const ERRORS = {
	"no-device": [401, "The request does not say which phone sent it."],
	"not-paired": [401, "This phone is not paired, or its pairing was removed."],
	"not-found": [404, "Not found."],
	"bad-id": [400, "The id does not have the form of a lesson or a picture."],
	"bad-body": [400, "The computer cannot read the data from the phone."],
	"bad-picture": [400, "The computer cannot read this picture."],
	"too-large": [413, "This is too large for a sync."],
	"too-many-lessons": [413, "The phone sent deletes for too many unknown lessons."],
	"total-limit": [413, "The computer has no more place for data from phones."],
	"day-limit": [429, "The phones sent too much data today. Try again tomorrow."],
	"try-later": [429, "The computer has other sync work. Try again later."],
	"lesson-busy": [409, "The computer works in this lesson. Try again later."],
	"graph-busy": [409, "The computer finds ideas in a lesson. Try again later."],
	"shared-unreadable": [409, "The computer cannot read this file. It did not change it."],
	"shared-newer": [409, "A newer version of OrbiTutor saved this data on the computer."],
	"images-missing": [409, "The computer needs pictures of this lesson."],
	unreadable: [409, "The computer cannot read its files of this lesson. It did not change them."],
	newer: [409, "A newer version of OrbiTutor saved this lesson on the computer."],
	"same-name": [409, "Another lesson on the computer has almost the same name of its file."],
	"disk-full": [507, "The disk of the computer is full."],
	"too-slow": [503, "The computer needed too much time for this lesson."],
	failed: [500, "The computer could not do this. Nothing is lost."],
} as const satisfies Record<string, readonly [number, string]>;
export type SyncErrorCode = keyof typeof ERRORS;

/** An error with a fixed code. `extra` has only codes, ids and numbers. */
export class SyncServiceError extends Error {
	readonly code: SyncErrorCode;
	readonly extra: { reason?: RefusalCode; missing?: string[] };
	constructor(code: SyncErrorCode, extra: SyncServiceError["extra"] = {}) {
		super(ERRORS[code][1]);
		this.name = "SyncServiceError";
		this.code = code;
		this.extra = extra;
	}
}

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
export const good = (body: unknown): Response => Response.json(body, { headers: HEADERS });
export const goodBytes = (bytes: Uint8Array, type: string): Response => new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { ...HEADERS, "Content-Type": type } });
export function bad({ code, message, extra }: SyncServiceError): Response {
	return Response.json({ code, error: message, ...extra }, { status: ERRORS[code][0], headers: HEADERS });
}
