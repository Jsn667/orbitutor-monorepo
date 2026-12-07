/**
 * PLAN durability: a finished turn awaits a confirmed flush. The turn
 * stream (src/server/pi/ui-stream.ts `confirmDurable`) holds its last
 * frames until the signed-in user's write-behind queue has committed the
 * settled turn to Postgres.
 */
import type { TurnHooks } from "@orbitutor/server/server/turn-hooks.ts";
import { isHosted } from "./mode.ts";
import { materializeReferencedUploads } from "./scratch.ts";
import { getLoadedUserData } from "./user-data.ts";
import { requireUser } from "./user-context.ts";

/** Hosted: the current user's confirmed flush, bound now (at turn start).
 * Desktop: undefined (the stream closes at settle, unchanged). */
export function turnDurability(): (() => Promise<void>) | undefined {
	if (!isHosted()) return undefined;
	const { userId } = requireUser();
	return () => getLoadedUserData(userId).flush();
}

/** Hosted: copy the uploads an input references (~/uploads/<id>/<name>)
 * into the user's scratch dir, so the file tools find them on this machine. */
async function materializeInputUploads(text: string): Promise<void> {
	await materializeReferencedUploads(requireUser().userId, text);
}

/** The turn hooks hooks.ts installs in the server package
 * (`configureTurnHooks`, packages/server/HOOKS.md). `beforeInput` is
 * present only when hosted, so a desktop turn has no extra step. */
export const hostedTurnHooks: TurnHooks = {
	get beforeInput() {
		return isHosted() ? materializeInputUploads : undefined;
	},
	confirmDurable: turnDurability,
};
