/**
 * Ownership gates for ids a route receives in its path, body or query
 * (HOOKS.md, group 1). An app serving several users installs gates that
 * answer 404 for an id the signed-in user does not own, before any
 * validation that could answer differently, so a response never tells
 * another user's id apart from one that never existed.
 *
 * Defaults (the desktop, one learner): every gate passes, and each route's
 * own responses stay as they are.
 */
import { hook } from "../lib/hook.ts";

type Body = Record<string, unknown>;

export interface OwnershipGates {
	/** A refusal unless the caller owns chat `chatId`; undefined passes. */
	foreignChat(chatId: string, body: Body): Response | undefined;
	/** A refusal unless the caller owns source folder `folderId`. */
	foreignFolder(folderId: string, body: Body): Response | undefined;
	/** Whether the caller owns the chat-keyed activity the abort route targets
	 *  (kind "turn": a chat; "extraction": a chat, notes source or run). */
	activityTargetOwned(kind: "turn" | "extraction", id: string): boolean;
}

export const desktopOwnershipGates: OwnershipGates = {
	foreignChat: () => undefined,
	foreignFolder: () => undefined,
	activityTargetOwned: () => true,
};

const gates = hook<OwnershipGates>("ownership-gates", desktopOwnershipGates);

/** Install (or with `undefined` remove) the app's ownership gates. */
export function configureOwnershipGates(value: OwnershipGates | undefined): void {
	gates.set(value);
}

/** A 404 with `body` (installed gates) unless the caller owns chat `chatId`. */
export function foreignChatRefusal(chatId: string, body: Body = { error: "Unknown chat" }): Response | undefined {
	return gates.get().foreignChat(chatId, body);
}

/** A 404 with `body` (installed gates) unless the caller owns folder `folderId`. */
export function foreignFolderRefusal(folderId: string, body: Body): Response | undefined {
	return gates.get().foreignFolder(folderId, body);
}

/** The abort route's ownership gate for chat-keyed activity. Default: true
 * (one learner; the route's outcomes are unchanged). */
export function activityTargetOwned(kind: "turn" | "extraction", id: string): boolean {
	return gates.get().activityTargetOwned(kind, id);
}
