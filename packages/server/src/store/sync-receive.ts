/** What another device sends goes into a family only through this function (ADR 0005, sections 2 and 9). */
import { mergeFamily, type Arrival, type SyncFamily, type WireFamily } from "@orbitutor/core/sync/index";
import { updateFamily } from "./sync-records.ts";
import { countReceived, versionsThatFit } from "./sync-received.ts";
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
export function receiveFamily(id: string, received: WireFamily, arrival: Arrival, limit?: number): ReceivedFamily {
	let before: SyncFamily | null = null;
	let result: ReceivedFamily | undefined;
	const family = updateFamily(id, (mine) => {
		before = mine;
		const { versions, full } = versionsThatFit(mine, received.versions, limit);
		result = { ...mergeFamily(id, mine, { ...received, versions }, arrival, strangeFamilies), tooLarge: full };
		return result.family;
	});
	countReceived(before, family, arrival.now);
	return { ...result!, family };
}
