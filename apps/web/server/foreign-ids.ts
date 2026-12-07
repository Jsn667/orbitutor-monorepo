/**
 * Hosted ownership gates for ids a route receives (path, body or query),
 * installed in the server package by hooks.ts (`configureOwnershipGates`,
 * packages/server/HOOKS.md).
 *
 * In hosted mode an id the signed-in user does not own answers 404 before
 * any validation that could answer differently (400 for a missing mode,
 * 409 for "nothing running"), so a response never tells another user's id
 * apart from one that never existed. Desktop: every gate passes and the
 * route's own responses stay byte-identical.
 */
import { extractionStatuses } from "@orbitutor/server/agent/subagents/extraction.ts";
import { desktopOwnershipGates, type OwnershipGates } from "@orbitutor/server/server/ownership-gates.ts";
import { isHosted } from "./mode.ts";
import { activeStores } from "./active-stores.ts";

type Body = Record<string, unknown>;

const notFound = (body: Body) => Response.json(body, { status: 404 });

/** Hosted: a 404 with `body` unless the user owns chat `chatId`. */
export function foreignChatRefusal(chatId: string, body: Body = { error: "Unknown chat" }): Response | undefined {
	if (!isHosted()) return undefined;
	return activeStores().chatStore.getChat(chatId) ? undefined : notFound(body);
}

/** Hosted: a 404 with `body` unless the user owns source folder `folderId`. */
export function foreignFolderRefusal(folderId: string, body: Body): Response | undefined {
	if (!isHosted()) return undefined;
	return activeStores().sourceOrganizationStore.read().folders.some((folder) => folder.id === folderId) ? undefined : notFound(body);
}

/** The abort route's gate for chat-keyed activity (kind "turn" or
 *  "extraction"). Desktop: always true. Hosted: true only for the signed-in
 *  user's chat or notes source, or a run in that user's own extraction
 *  registry — another user's id answers 404, exactly like an id that never
 *  existed. */
export function activityTargetOwned(kind: "turn" | "extraction", id: string): boolean {
	if (!isHosted()) return desktopOwnershipGates.activityTargetOwned(kind, id);
	if (activeStores().chatStore.getChat(id)) return true;
	if (kind === "turn") return false;
	if (extractionStatuses().some((run) => run.chatId === id)) return true;
	return activeStores().graphStore.readSources().some((source) => source.id === id);
}

export const hostedOwnershipGates: OwnershipGates = {
	foreignChat: foreignChatRefusal,
	foreignFolder: foreignFolderRefusal,
	activityTargetOwned,
};
