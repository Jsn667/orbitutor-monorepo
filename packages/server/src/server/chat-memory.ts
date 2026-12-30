import { discardChatDeliveries } from "./jobs.ts";
import { sideChats } from "./side-chat.ts";
import { clearTurnFailure, rememberTurnFailure, turnFailure } from "./turn-runs.ts";

/** Removes what the memory of the server has about a deleted lesson. */
export function forgetChat(chatId: string): void {
	discardChatDeliveries(chatId);
	clearTurnFailure(chatId);
	sideChats.stopAll(chatId); // a running side answer has nowhere left to land
}

/**
 * A sync gave other versions to these records. The failure of a turn goes with
 * its version to the new record, and no other version shows it.
 */
export function moveChatMemory(replaced: readonly { id: string; to?: string }[]): void {
	const failures = replaced.map(({ id, to }) => [to, turnFailure(id)] as const);
	for (const { id } of replaced) forgetChat(id);
	for (const [to, failure] of failures) if (to !== undefined && failure !== undefined) rememberTurnFailure(to, failure);
}
