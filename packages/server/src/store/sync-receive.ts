/** What another device sends goes into a family only through this file (ADR 0005, sections 2 and 9): `sync-prepare.ts` calls the merge in a worker, and then the server calls `commitLesson`. */
import { mergeFamily, type Arrival, type SyncFamily, type WireFamily } from "@orbitutor/core/sync/index";
import { Changed, changesNothing, commitWrite, type FamilyWrite } from "./sync-commit.ts";
import { folderStamp, foldersOrState, recordIdsOf, stampsOf } from "./sync-load.ts";
import { isSame } from "./sync-records.ts";
import { countGrowth, familySize, STORE_LIMITS, versionsThatFit, type Growth } from "./sync-received.ts";
import { strangeFamilies } from "./sync-trash.ts";

export type ReceivedFamily = ReturnType<typeof mergeFamily> & {
	/** The new versions that this computer did not take, because the family is too large with them. */
	tooLarge: number;
};

/** The merge with the limits of this computer. It writes nothing. `received` comes from the parser. */
export function mergeReceived(id: string, mine: SyncFamily | null, received: WireFamily, arrival: Arrival, limit = STORE_LIMITS.familyBytes, others = strangeFamilies): ReceivedFamily {
	const { versions, full } = versionsThatFit(mine, received.versions, limit);
	const result = { ...mergeFamily(id, mine, { ...received, versions }, arrival, others), tooLarge: full };
	// The merge copies a side chat into each version with its message. Thus only the result shows the real size.
	const size = familySize(result.family);
	if (versions.length === 0 || size <= limit || size <= familySize(mine)) return result;
	return { ...mergeFamily(id, mine, { ...received, versions: [] }, arrival, others), tooLarge: received.versions.length };
}

/** No file of the lesson changed after the preparation. */
export const isUnchanged = ({ id, stamps }: FamilyWrite): boolean => isSame(stampsOf(id, recordIdsOf(id)), stamps);

/**
 * Puts a prepared lesson in its place. It has no `await`, and it writes no large
 * file. False: a file or a folder of the lesson changed after the preparation, so the caller prepares it again.
 */
export function commitLesson(write: FamilyWrite, growth: Growth, now: number): boolean {
	if (!isUnchanged(write)) return false;
	const folders = foldersOrState();
	if (typeof folders === "string" || folderStamp(recordIdsOf(write.id), folders) !== write.stamps.folders) return false;
	if (changesNothing(write)) return true;
	countGrowth(growth, now);
	try {
		commitWrite(write);
		return true;
	} catch (error) {
		// After the first change, the data is on the disk, and the next start completes the write.
		if (isUnchanged(write)) countGrowth(growth, now, true);
		if (error instanceof Changed) return false;
		throw error;
	}
}
