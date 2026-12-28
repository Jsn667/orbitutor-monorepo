/** What another device sends goes into a family only through this function (ADR 0005, sections 2 and 9). */
import { mergeFamily, type Arrival, type SyncFamily, type WireFamily } from "@orbitutor/core/sync/index";
import { updateSyncedFamily } from "./sync-records.ts";
import { countReceived, familySize, STORE_LIMITS, versionsThatFit } from "./sync-received.ts";
import { strangeFamilies } from "./sync-trash.ts";

export type ReceivedFamily = ReturnType<typeof mergeFamily> & {
	/** The new versions that this computer did not take, because the family is too large with them. */
	tooLarge: number;
};

/**
 * Merges and saves what a phone sent. `received` comes from the parser. A family
 * over its limit still takes the delete records and the versions that fit.
 * Throws `SyncStoreError` or the error of the disk. Then nothing is lost, and
 * the same request can come again.
 */
export function receiveFamily(id: string, received: WireFamily, arrival: Arrival, limit = STORE_LIMITS.familyBytes): ReceivedFamily {
	let before: SyncFamily | null = null;
	let result: ReceivedFamily | undefined;
	const family = updateSyncedFamily(id, (mine) => {
		before = mine;
		const { versions, full } = versionsThatFit(mine, received.versions, limit);
		result = { ...mergeFamily(id, mine, { ...received, versions }, arrival, strangeFamilies), tooLarge: full };
		// The merge copies a side chat into each version with its message. Thus only the result shows the real size.
		const size = familySize(result.family);
		if (versions.length > 0 && size > limit && size > familySize(mine)) {
			result = { ...mergeFamily(id, mine, { ...received, versions: [] }, arrival, strangeFamilies), tooLarge: received.versions.length };
		}
		return result.family;
	});
	countReceived(before, family, arrival.now);
	return { ...result!, family };
}
