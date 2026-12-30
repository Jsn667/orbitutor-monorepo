/**
 * The slow work of the sync service (ADR 0005, S4). `worker.ts` runs these
 * functions in a worker, so a time limit can stop each one. They read the files
 * of the lessons and change none of them. New files go to a folder of their own.
 */
import * as fs from "node:fs";
import type { LhMessage } from "@orbitutor/core/native-messages";
import type { PracticeEvent } from "@orbitutor/core/practice-ledger";
import {
	familyHash, leftOut, messagesHash, nameHash, newCompletedLines, newFamily, newReviewLines, parseFamily, SyncRefusal, trashKey, versionsToSend, wireDeletes, wireVersion,
	type ImageBytes, type LeftOut, type RefusalCode, type SyncFamily, type SyncVersion, type WireDelete, type WireFamily,
} from "@orbitutor/core/sync/index";
import { ledgerStamp, practiceReviewStore } from "../../store/practice-reviews.ts";
import { familyIdOf, readFamily, recordIdsOf, stampsOf } from "../../store/sync-load.ts";
import { isPictureId, PICTURE_LIMITS, pictureType, savePicture, type PictureAnswer } from "../../store/sync-pictures.ts";
import { prepareReceived, type Prepared } from "../../store/sync-prepare.ts";
import { SERVICE_LIMITS } from "./limits.ts";
import { parseJsonBody } from "./scan.ts";
import { hashFolders, hashGraph, hashLedger, lacksPlaces, mergeFolders, mergeGraph, placeIdeas, readFolders, readGraph, readLedger } from "./work-shared.ts";

/** Why the sync cannot use the files of a lesson. */
export type FamilyProblem = "missing" | "unreadable" | "newer";

// ─── A lesson that arrives ───────────────────────────────────────────────────

export interface ReceiveInput {
	family: string;
	body: Uint8Array;
	/** The id of the phone. It comes from the token, never from the body. */
	carrier: string;
	now: number;
	/** For the ready files. The server removes it, also after a stop of the worker. */
	folder: string;
}
export type ReceiveOutput = ({ state: "refused"; reason: RefusalCode } | Prepared) & {
	/** The messages of the received version, for the hash after the save. */
	messageIds?: string[];
};

/** The body of a lesson request: one version or none, the delete records, and the pictures that the phone does not have. */
function parseLesson(bytes: Uint8Array, family: string): { wire: WireFamily; unavailable: Set<string> } {
	const raw = parseJsonBody(bytes);
	const wire = parseFamily(raw, family, "phone");
	if (wire.versions.length > 1) throw new SyncRefusal("too-many");
	const list = Object.hasOwn(raw as object, "unavailable") ? (raw as { unavailable: unknown }).unavailable : [];
	if (!Array.isArray(list) || !list.every((id) => typeof id === "string" && isPictureId(id))) throw new SyncRefusal("shape");
	if (list.length > SERVICE_LIMITS.unavailable) throw new SyncRefusal("too-many");
	return { wire, unavailable: new Set(list as string[]) };
}

export function receive({ family, body, carrier, now, folder }: ReceiveInput): ReceiveOutput {
	let lesson: ReturnType<typeof parseLesson>;
	try {
		lesson = parseLesson(body, family);
	} catch (error) {
		if (error instanceof SyncRefusal) return { state: "refused", reason: error.code };
		throw error;
	}
	fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
	const prepared = prepareReceived(family, lesson.wire, { from: "phone", carrier, now }, { unavailable: lesson.unavailable, folder });
	return { ...prepared, messageIds: lesson.wire.versions.flatMap((version) => version.messages.map((message) => message.id)) };
}

// ─── What the disk has ───────────────────────────────────────────────────────

export interface FamilyState {
	hash: string;
	nameHash: string;
	leftOut: LeftOut;
}
const stateOf = (family: SyncFamily): FamilyState => ({ hash: familyHash(family), nameHash: nameHash(family), leftOut: leftOut(family) });

/** The hash of one family for the manifest. */
export function hashFamily({ family }: { family: string }): { state: FamilyProblem } | ({ state: "ok" } & FamilyState) {
	const read = readFamily(family);
	return read.state === "ok" ? { state: "ok", ...stateOf(read.family) } : { state: read.state };
}

export interface CheckInput {
	family: string;
	/** The received messages that this computer did not have before. */
	newIds: readonly string[];
	carrier: string;
	now: number;
}
export type CheckOutput =
	| { state: Exclude<FamilyProblem, "missing"> }
	| ({ state: "ok"; messagesHash: string; lines: PracticeEvent[]; ledger: string; waits: boolean } & FamilyState);

/**
 * Reads the lesson again after its save. The answer to the phone thus says what
 * the disk has. `lines` are the practice results that the ledger does not have
 * yet. They are only good while the ledger has the stamp `ledger`. `waits` is
 * true when a version in the Trash has results that come only after a restore.
 */
export function checkFamily({ family: id, newIds, carrier, now }: CheckInput): CheckOutput {
	const read = readFamily(id);
	if (read.state === "unreadable" || read.state === "newer") return { state: read.state };
	// A request with no version and no delete record saves nothing.
	const family = read.state === "ok" ? read.family : newFamily(id);
	const saved = new Map<string, LhMessage>();
	for (const version of [...family.versions, ...family.trash.map((entry) => entry.version)]) for (const message of version.messages) if (!saved.has(message.id)) saved.set(message.id, message);
	const ledger = ledgerStamp();
	const events = practiceReviewStore.readEvents();
	const newLines = (known: PracticeEvent[], versions: SyncVersion[]): PracticeEvent[] => {
		const lesson = { ...family, versions };
		const linesOf = (all: PracticeEvent[], from: { device: string | undefined; ownOnly?: boolean }) =>
			[...newCompletedLines(all, lesson, { now, ...from }), ...newReviewLines(all, lesson, { now, ...from, familyIdOf })];
		// The own results first. Else "Remove device" would also remove them.
		const own = linesOf(known, { device: undefined, ownOnly: true });
		return [...own, ...linesOf([...known, ...own], { device: carrier })];
	};
	const lines = newLines(events, family.versions);
	return {
		state: "ok",
		...stateOf(family),
		messagesHash: messagesHash(newIds.flatMap((messageId) => saved.get(messageId) ?? [])),
		lines,
		ledger,
		waits: newLines([...events, ...lines], family.trash.map((entry) => entry.version)).length > 0,
	};
}

// ─── A lesson that leaves ────────────────────────────────────────────────────

/** A lesson as it travels. */
interface OpenLesson {
	id: string;
	stamps: string;
	family: SyncFamily;
	versions: Map<string, SyncVersion>;
	pictures: Map<string, ImageBytes>;
}
/** The last lesson that a phone read. A phone asks for its versions and pictures one after the other. */
let last: OpenLesson | null = null;

function openLesson(id: string): FamilyProblem | OpenLesson {
	const { family: file, records } = stampsOf(id, recordIdsOf(id));
	const stamps = JSON.stringify([file, ...records]);
	if (last?.id === id && last.stamps === stamps) return last;
	last = null;
	const read = readFamily(id);
	if (read.state !== "ok") return read.state;
	const pictures = new Map<string, ImageBytes>();
	const versions = new Map(versionsToSend(read.family).map((version) => [trashKey(version), wireVersion(version, "computer", pictures)]));
	return (last = { id, stamps, family: read.family, versions, pictures });
}

/** The body of the answer to a phone that gets a lesson. */
export interface LessonBody extends FamilyState {
	/** The names of all versions that travel. */
	keys: string[];
	/** Only without the query `version`. */
	deletes?: WireDelete[];
	/** Null: the version does not fit beside the delete records. The phone asks for it alone. */
	version: { key: string; lesson: SyncVersion } | null;
}
const bytesOf = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

/** `version` is a `trashKey`. Without it, the answer has the delete records and the first version. */
export function readLesson({ family: id, version }: { family: string; version: string | null }): { state: FamilyProblem | "no-version" } | { state: "ok"; body: Uint8Array } {
	const lesson = openLesson(id);
	if (typeof lesson === "string") return { state: lesson };
	const keys = [...lesson.versions.keys()];
	const key = version ?? keys[0];
	const wire = key === undefined ? undefined : lesson.versions.get(key);
	if (version !== null && !wire) return { state: "no-version" };
	const state = { ...stateOf(lesson.family), keys };
	const one = wire ? { key: key!, lesson: wire } : null;
	if (version !== null) return { state: "ok", body: bytesOf({ ...state, version: one } satisfies LessonBody) };
	const deletes = wireDeletes(lesson.family);
	const body = bytesOf({ ...state, deletes, version: one } satisfies LessonBody);
	return { state: "ok", body: body.length < SERVICE_LIMITS.bodyBytes ? body : bytesOf({ ...state, deletes, version: null } satisfies LessonBody) };
}

/** A picture of a lesson that travels. The type comes from the bytes. */
export function readLessonPicture({ family, id }: { family: string; id: string }): { state: FamilyProblem | "no-picture" | "too-large" } | { state: "ok"; bytes: Uint8Array; type: string } {
	const lesson = openLesson(family);
	if (typeof lesson === "string") return { state: lesson };
	const picture = lesson.pictures.get(id);
	if (!picture) return { state: "no-picture" };
	const bytes = new Uint8Array(Buffer.from(picture.data, "base64"));
	const type = pictureType(bytes);
	if (type === null) return { state: "no-picture" };
	return bytes.length > PICTURE_LIMITS.bytes ? { state: "too-large" } : { state: "ok", bytes, type };
}

export const takePicture = ({ id, bytes }: { id: string; bytes: Uint8Array }): PictureAnswer => savePicture(id, bytes);

/** All work items, by name. */
export const WORK = {
	receive, checkFamily, hashFamily, readLesson, readLessonPicture, takePicture,
	mergeGraph, hashGraph, readGraph, lacksPlaces, placeIdeas, mergeFolders, hashFolders, readFolders, hashLedger, readLedger,
};
export type Work = typeof WORK;
