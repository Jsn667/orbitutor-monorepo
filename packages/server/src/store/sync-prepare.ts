/**
 * The slow part of a lesson from a phone (ADR 0005, S4): the read of the family,
 * the merge and the new files. It runs in a worker (`server/sync/worker.ts`), so
 * a time limit can stop it at each point. It changes no lesson. The server then
 * calls `commitLesson`, which only gives the ready files their names.
 */
import type { LhMessage } from "@orbitutor/core/native-messages";
import { attachImages, comparedOf, isDeleted, isLessonSize, isStartOf, recordsOf, trashKey, type Arrival, type Budget, type SyncFamily, type SyncVersion, type WireFamily } from "@orbitutor/core/sync/index";
import { changesNothing, readyWrite, type FamilyWrite } from "./sync-commit.ts";
import { FOR_SYNC, load, SyncStoreError, type Loaded } from "./sync-load.ts";
import { pictureSize, readPicture } from "./sync-pictures.ts";
import { mergeReceived } from "./sync-receive.ts";
import { growthOf, STORE_LIMITS, type Growth } from "./sync-received.ts";
import { emptyLoad, familyWrite } from "./sync-records.ts";
import { strangeFamilies } from "./sync-trash.ts";

const MB = 1024 * 1024;
/**
 * Another device can make a lesson only this large, with the measure of
 * `BUDGETS.lesson`. That limit is higher, so the learner can always continue the lesson here.
 */
export const GROWTH: Required<Budget> = { items: 4_500, bytes: 14 * MB, values: 800_000 };

/** Where the received version is after the merge. Only `here` and `trash` are on this computer. */
export type VersionPlace = "here" | "trash" | "deleted" | "too-large" | "full";
export interface MergeAnswer {
	/** Null: the request had no version. */
	place: VersionPlace | null;
	/** The received messages that this computer had already. The hash of the new messages does not have them. */
	knownIds: string[];
	/** The versions that the request moved to the Trash (`trashKey`). */
	moved: string[];
	/** The new parts that had no place in a list. */
	full: number;
	early: boolean;
}
export type Prepared =
	| { state: "unreadable" | "newer" | "same-name" | "pending" | "too-many-lessons" }
	| { state: "images-missing"; missing: string[] }
	| { state: "ready"; write: FamilyWrite; growth: Growth; answer: MergeAnswer; pictures: string[]; replaced: Replaced[] };

/** A record that goes away or gets another version. `to` is the new record of its version. Without it, the version is not in the lessons any more. */
export interface Replaced {
	id: string;
	to?: string;
}

export interface PrepareOptions {
	/** The pictures that the phone does not have any more. */
	unavailable: ReadonlySet<string>;
	/** A new empty folder on the disk of the lessons. */
	folder: string;
	limit?: number;
	growthLimit?: Required<Budget>;
	strangeLimit?: number;
}

export function prepareReceived(id: string, wire: WireFamily, arrival: Arrival, options: PrepareOptions): Prepared {
	const read = load(id, FOR_SYNC);
	if (read.state === "unreadable" || read.state === "newer") return { state: read.state };
	const loaded = read.state === "ok" ? read : emptyLoad(id);
	// The server completes the stopped write first.
	if (loaded.pending) return { state: "pending" };
	const saved = read.state === "ok" ? read.family : null;
	let strange: SyncFamily[] | undefined;
	const others = () => (strange ??= strangeFamilies());
	const [received] = wire.versions;
	const isTooLarge = received !== undefined && growsTooMuch(saved, received, options.growthLimit ?? GROWTH);
	const pictures = new Pictures(options.unavailable);
	const mine = saved && received ? withLatePictures(saved, received, pictures) : saved;
	const versions = received && !isTooLarge ? [withPictures(mine, received, pictures)] : [];
	if (pictures.missing.size > 0) return { state: "images-missing", missing: [...pictures.missing].sort() };

	const merged = mergeReceived(id, mine, { versions, deletes: wire.deletes }, arrival, options.limit, others);
	// This check is on the result, because a record can also delete the version of its own request.
	if (saved === null && isStrange(merged.family)) {
		const known = others().filter((family) => family.deletes.some((record) => record.carrier === arrival.carrier)).length;
		if (known >= (options.strangeLimit ?? STORE_LIMITS.strangeFamilies)) return { state: "too-many-lessons" };
	}
	let write: FamilyWrite;
	try {
		write = familyWrite(loaded, merged.family);
	} catch (error) {
		if (error instanceof SyncStoreError && error.code === "id") return { state: "same-name" };
		throw error;
	}
	return {
		state: "ready",
		write: changesNothing(write) ? write : readyWrite(write, options.folder),
		growth: growthOf(saved, merged.family),
		answer: {
			place: received ? placeOf(received, merged.family, isTooLarge || merged.tooLarge > 0) : null,
			knownIds: merged.knownIds,
			moved: merged.movedToTrash.map(trashKey),
			full: merged.full,
			early: merged.early,
		},
		pictures: [...pictures.used],
		replaced: replacedRecords(loaded, merged.family),
	};
}

/** The lesson has only delete records here. */
const isStrange = (family: SyncFamily): boolean => family.versions.length === 0 && family.trash.length === 0 && family.deletes.length > 0;
/** A record whose version only grows is not one of them. */
function replacedRecords({ kept }: Loaded, next: SyncFamily): Replaced[] {
	const before = new Map(kept.flatMap(({ record, version }) => (record ? [[record.id, comparedOf(version.messages)] as const] : [])));
	const after = new Map(recordsOf(next).map(({ recordId, version }) => [recordId, comparedOf(version.messages)]));
	return [...new Set([...before.keys(), ...after.keys()])].flatMap((id): Replaced[] => {
		const [old, now] = [before.get(id), after.get(id)];
		if (old && now && isStartOf(old, now)) return [];
		const to = old && [...after].find(([, version]) => isStartOf(old, version))?.[0];
		return [to === undefined ? { id } : { id, to }];
	});
}
const allVersions = (family: SyncFamily | null): SyncVersion[] => (family ? [...family.versions, ...family.trash.map((entry) => entry.version)] : []);

/** The merge saves the own text of a known message. Thus the size is the one of these texts, and not the one of the request. */
function growsTooMuch(mine: SyncFamily | null, received: SyncVersion, limit: Required<Budget>): boolean {
	const own = new Map<string, LhMessage>();
	for (const version of allVersions(mine)) for (const message of version.messages) if (!own.has(message.id)) own.set(message.id, message);
	const messages = received.messages.map((message) => own.get(message.id) ?? message);
	const whole = comparedOf(messages);
	if (allVersions(mine).some((version) => isStartOf(whole, comparedOf(version.messages)))) return false;
	return !isLessonSize(messages, limit);
}

function placeOf({ messages }: SyncVersion, family: SyncFamily, isTooLarge: boolean): VersionPlace {
	const whole = comparedOf(messages);
	const isIn = (versions: readonly SyncVersion[]) => versions.some((version) => isStartOf(whole, comparedOf(version.messages)));
	if (isIn(family.versions)) return "here";
	if (isIn(family.trash.map((entry) => entry.version))) return "trash";
	if (isTooLarge) return "too-large";
	return isDeleted(whole.ids.slice(0, whole.core), family.deletes) ? "deleted" : "full";
}

// ─── The pictures ────────────────────────────────────────────────────────────

class Pictures {
	readonly missing = new Set<string>();
	readonly used = new Set<string>();
	private readonly unavailable: ReadonlySet<string>;
	constructor(unavailable: ReadonlySet<string>) {
		this.unavailable = unavailable;
	}
	/** Null: the phone must send it, or the learner sees "not available". */
	read = (id: string, mimeType: string): string | null => {
		const data = readPicture(id, mimeType);
		if (data !== null) this.used.add(id);
		else if (!this.unavailable.has(id)) this.missing.add(id);
		return data;
	};
}
const attach = (message: LhMessage, pictures: Pictures): LhMessage => (hasPicture(message) ? attachImages(message, pictures.read) : message);
/** A picture with no bytes is only in these two places (`attachImages`). */
const hasPicture = ({ content, details }: { content?: unknown; details?: unknown }): boolean => JSON.stringify([content, (details as { images?: unknown } | undefined)?.images]).includes('"sha256"');

/** The received version with the bytes of its new pictures. A picture with a false type stays out. */
function withPictures(mine: SyncFamily | null, version: SyncVersion, pictures: Pictures): SyncVersion {
	const known = new Set(allVersions(mine).flatMap((own) => own.messages.map((message) => message.id)));
	const snapshots: Record<string, object> = Object.assign({}, ...allVersions(mine).map((own) => own.imageSnapshots ?? {}));
	const { imageSnapshots, ...rest } = version;
	const kept = Object.entries(imageSnapshots ?? {}).flatMap(([id, image]) => {
		if (Object.hasOwn(snapshots, id)) return [[id, snapshots[id]!] as const];
		const data = pictures.read(id, image.mimeType);
		// The size also comes from the bytes: the screen makes a place for it.
		return data === null ? [] : [[id, { ...image, ...pictureSize(Buffer.from(data, "base64"), image.mimeType), data }] as const];
	});
	return {
		...rest,
		messages: version.messages.map((message) => (known.has(message.id) ? message : attach(message, pictures))),
		...(kept.length > 0 ? { imageSnapshots: Object.fromEntries(kept) as SyncVersion["imageSnapshots"] } : {}),
	};
}

/** A lesson that came with no picture gets it when the phone has it later. */
function withLatePictures(mine: SyncFamily, received: SyncVersion, pictures: Pictures): SyncFamily {
	const ids = new Set(received.messages.map((message) => message.id));
	const fill = (version: SyncVersion): SyncVersion => ({ ...version, messages: version.messages.map((message) => (ids.has(message.id) ? attach(message, pictures) : message)) });
	return { ...mine, versions: mine.versions.map(fill), trash: mine.trash.map((entry) => ({ ...entry, version: fill(entry.version) })) };
}
