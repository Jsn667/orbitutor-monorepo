/**
 * Hosted ownership gates for ids a route receives (path, body or query).
 *
 * In hosted mode an id the signed-in user does not own answers 404 before
 * any validation that could answer differently (400 for a missing mode,
 * 409 for "nothing running"), so a response never tells another user's id
 * apart from one that never existed. Desktop: every gate returns undefined
 * and the route's own responses stay byte-identical.
 */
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
