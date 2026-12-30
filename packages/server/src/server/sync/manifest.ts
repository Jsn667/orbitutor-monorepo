/** The manifest of the sync (ADR 0005, section 1): the hash of each lesson. A phone gets only the lessons with another hash. */
import { CURRENT_CHAT_VERSION } from "@orbitutor/core/contracts";
import { registryState } from "../../agent/registry-scope.ts";
import { readLessonFolders } from "../../store/source-organization.ts";
import { familyFileIds, familyStamp } from "../../store/sync-files.ts";
import { dataFolderId } from "../../store/sync-folder-id.ts";
import { lessonIndex, stampsOf } from "../../store/sync-load.ts";
import { stores } from "../stores.ts";
import { isLessonBusy } from "./busy.ts";
import { SERVICE_LIMITS } from "./limits.ts";
import { runWork } from "./run-work.ts";

/** The version of the requests and the bodies. */
export const SYNC_FORMAT = 1;
export type ManifestState = "ok" | "busy" | "unreadable" | "newer";
export interface ManifestFamily {
	family: string;
	state: ManifestState;
	/** Only with the state `ok` or `busy`. */
	hash?: string;
	nameHash?: string;
}
export interface Manifest {
	/** The id of the data folder. */
	folder: string;
	/** The clock of the computer in milliseconds. */
	now: number;
	formats: { sync: number; lesson: number };
	families: ManifestFamily[];
	/** The `after` of the next page. Null: this is the last one. */
	next: string | null;
}

type Known = { stamp: string; value: Omit<ManifestFamily, "family"> };
/** The hash of each lesson, or that a newer app saved it, until one of its files or its folder changes. */
const known = () => registryState("__lhSyncHashes", () => new Map<string, Known>());

/** One lesson with a problem does not stop the others. */
async function stateOf(family: string, stamp: string): Promise<Known["value"]> {
	const saved = known().get(family);
	if (saved?.stamp === stamp) return saved.value;
	try {
		const read = await runWork("hashFamily", { family });
		// "missing": the learner erased it after the list was made. The next manifest does not have it.
		const value: Known["value"] = read.state === "ok" ? { state: "ok", hash: read.hash, nameHash: read.nameHash } : { state: read.state === "missing" ? "busy" : read.state };
		// A read that failed can work the next time, also when the file does not change.
		if (read.state === "ok" || read.state === "newer") known().set(family, { stamp, value });
		return value;
	} catch (error) {
		console.error(`[sync] the hash of family ${family} is not known:`, error);
		return { state: "busy" };
	}
}

/** After this many lessons, other requests get their turn. */
const TURN = 50;

/** `after` is the last family of the page before. */
export async function readManifest(after: string | null, { page, pageMs }: { page: number; pageMs: number } = SERVICE_LIMITS): Promise<Manifest> {
	const index = lessonIndex();
	const all = [...new Set([...index.keys(), ...familyFileIds()])].sort();
	const waiting = all.filter((family) => after === null || family > after);
	const folders = foldersOf();
	const families: ManifestFamily[] = [];
	const end = Date.now() + pageMs;
	for (const family of waiting) {
		if (families.length >= page || (families.length > 0 && Date.now() > end)) break;
		const records = index.get(family) ?? [];
		const { family: file, records: stamps } = stampsOf(family, records);
		const value = await stateOf(family, JSON.stringify([file, ...stamps, records.map((id) => folders?.get(id) ?? null), folders === null]));
		families.push({ family, ...value });
		if (families.length % TURN === 0) await new Promise((resolve) => setImmediate(resolve));
	}
	stores.syncStore.readJobsOnce(() => {
		for (const item of families) if (item.state === "ok" && isLessonBusy(index.get(item.family) ?? [])) item.state = "busy";
	});
	for (const family of known().keys()) if (!index.has(family) && familyStamp(family) === null) known().delete(family);
	return {
		folder: dataFolderId(),
		now: Date.now(),
		formats: { sync: SYNC_FORMAT, lesson: CURRENT_CHAT_VERSION },
		families,
		next: families.length < waiting.length ? families.at(-1)!.family : null,
	};
}

/** Null: the list of the folders cannot be read. Then no lesson can sync (`load`). */
function foldersOf(): ReturnType<typeof readLessonFolders> | null {
	try {
		return readLessonFolders();
	} catch {
		return null;
	}
}
