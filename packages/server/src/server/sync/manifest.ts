/** The manifest of the sync (ADR 0005, section 1): the hash of each lesson. A phone gets only the lessons with another hash. */
import { CURRENT_CHAT_VERSION } from "@orbitutor/core/contracts";
import { registryState } from "../../agent/registry-scope.ts";
import { graphSyncStamp } from "../../store/graph-sync.ts";
import { ledgerStamp } from "../../store/practice-reviews.ts";
import { organizationStamp, readLessonFolders } from "../../store/source-organization.ts";
import { familyFileIds, familyStamp } from "../../store/sync-files.ts";
import { dataFolderId } from "../../store/sync-folder-id.ts";
import { lessonIndex, stampsOf } from "../../store/sync-load.ts";
import { ensurePracticeBackfill } from "../practice.ts";
import { stores } from "../stores.ts";
import { isLessonBusy } from "./busy.ts";
import { SERVICE_LIMITS } from "./limits.ts";
import { runWork } from "./run-work.ts";
import { isGraphBusy } from "./shared.ts";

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
/** One hash for what all lessons share. */
export interface ManifestPart {
	state: ManifestState;
	/** Only with the state `ok` or `busy`. */
	hash?: string;
}
export interface Manifest {
	/** The id of the data folder. */
	folder: string;
	/** The clock of the computer in milliseconds. */
	now: number;
	formats: { sync: number; lesson: number };
	/** The knowledge graph with the notes, the folders, and the practice ledger. */
	graph: ManifestPart;
	organization: ManifestPart;
	practice: ManifestPart;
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

const PARTS = {
	graph: { work: "hashGraph", stamp: graphSyncStamp },
	organization: { work: "hashFolders", stamp: organizationStamp },
	practice: { work: "hashLedger", stamp: ledgerStamp },
} as const;
const knownParts = () => registryState("__lhSyncParts", () => new Map<string, { stamp: string; value: ManifestPart }>());
/** A problem with one part does not stop the lessons and the other parts. */
async function partOf(name: keyof typeof PARTS): Promise<ManifestPart> {
	const { work, stamp } = PARTS[name];
	try {
		// Else a phone with no ledger sees the hash of an empty one, and does not ask for the results of the old lessons.
		if (name === "practice") ensurePracticeBackfill(stores.practiceReviewStore, stores.chatStore);
		const now = stamp();
		const saved = knownParts().get(name);
		if (saved?.stamp === now) return saved.value;
		const read = await runWork(work, undefined, name === "graph" ? SERVICE_LIMITS.graphMs : undefined);
		const value: ManifestPart = read.state === "ok" ? { state: "ok", hash: read.hash } : { state: read.state };
		if (read.state === "ok") knownParts().set(name, { stamp: now, value });
		return value;
	} catch (error) {
		console.error(`[sync] the hash of "${name}" is not known:`, error);
		return { state: "busy" };
	}
}
async function partsOf(): Promise<Pick<Manifest, keyof typeof PARTS>> {
	const graph = await partOf("graph");
	const parts = { graph, organization: await partOf("organization"), practice: await partOf("practice") };
	return { ...parts, graph: graph.state === "ok" && isGraphBusy() ? { ...graph, state: "busy" } : graph };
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
	const parts = await partsOf();
	for (const family of known().keys()) if (!index.has(family) && familyStamp(family) === null) known().delete(family);
	return {
		folder: dataFolderId(),
		now: Date.now(),
		formats: { sync: SYNC_FORMAT, lesson: CURRENT_CHAT_VERSION },
		...parts,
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
