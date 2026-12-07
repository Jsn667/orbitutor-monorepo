/**
 * PLAN durability: a finished turn awaits a confirmed flush. The turn
 * stream (src/server/pi/ui-stream.ts `confirmDurable`) holds its last
 * frames until the signed-in user's write-behind queue has committed the
 * settled turn to Postgres.
 */
import { isHosted } from "./mode.ts";
import { getLoadedUserData } from "./user-data.ts";
import { requireUser } from "./user-context.ts";

/** Hosted: the current user's confirmed flush, bound now (at turn start).
 * Desktop: undefined (the stream closes at settle, unchanged). */
export function turnDurability(): (() => Promise<void>) | undefined {
	if (!isHosted()) return undefined;
	const { userId } = requireUser();
	return () => getLoadedUserData(userId).flush();
}
