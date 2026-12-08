/**
 * PLAN durability: a finished turn awaits a confirmed flush. The turn
 * stream (src/server/pi/ui-stream.ts `confirmDurable`) holds its last
 * frames until the signed-in user's write-behind queue has committed the
 * settled turn to Postgres.
 */
import type { TurnHooks } from "@orbitutor/server/server/turn-hooks.ts";
import { materializeReferencedUploads } from "./scratch.ts";
import { getLoadedUserData } from "./user-data.ts";
import { requireUser } from "./user-context.ts";

/** The current user's confirmed flush, bound now (at turn start). */
export function turnDurability(): (() => Promise<void>) | undefined {
	const { userId } = requireUser();
	return () => getLoadedUserData(userId).flush();
}

/** Copy the uploads an input references (~/uploads/<id>/<name>)
 * into the user's scratch dir, so the file tools find them on this machine. */
async function materializeInputUploads(text: string): Promise<void> {
	await materializeReferencedUploads(requireUser().userId, text);
}

/** The turn hooks hooks.ts installs in the server package
 * (`configureTurnHooks`, packages/server/HOOKS.md). */
export const hostedTurnHooks: TurnHooks = {
	beforeInput: materializeInputUploads,
	confirmDurable: turnDurability,
};
