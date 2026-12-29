import { discardChatDeliveries } from "./jobs.ts";
import { sideChats } from "./side-chat.ts";
import { clearTurnFailure } from "./turn-runs.ts";

/** Removes what the memory of the server has about a deleted lesson. */
export function forgetChat(chatId: string): void {
	discardChatDeliveries(chatId);
	clearTurnFailure(chatId);
	sideChats.stopAll(chatId); // a running side answer has nowhere left to land
}
