/**
 * The rules of the two-way sync (ADR 0005), from the lesson engine. The engine
 * is large, and the mirror opens the store when the app starts. Thus the store
 * loads the rules at the first use.
 *
 * Use only this copy of the rules. It keeps the hashes of the graph lines in
 * memory, and another copy does not have them.
 */
import type * as Rules from "@orbitutor/core/sync/index";

export const syncRules = (): typeof Rules =>
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	(require("lh-solo-engine") as typeof import("lh-solo-engine")).sync;

/** The clock of this phone for the rules. `stamp` is an ISO time. */
export const phoneClock = (stamp: string): Rules.SyncClock => ({
	now: Date.parse(stamp),
	device: "phone",
});
