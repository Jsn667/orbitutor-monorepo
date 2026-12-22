/**
 * The study summary of slice L6 (docs/practice/PLAN.md 4.9) from the chat
 * store: the streak, the month calendar and the counts. The fold itself is
 * pure core (core/study-summary.ts). The stores are the active ones, so the
 * web app reads only the signed-in user's chats.
 */
import { studySummary, type StudyChat, type StudySummary } from "@orbitutor/core/study-summary";
import { stores } from "./stores.ts";

/** The summary in `timeZone` (an IANA name; missing or not valid gives UTC with a flag). */
export function studySummaryFor(timeZone: string | null, now: number = Date.now()): StudySummary {
	const chats: StudyChat[] = [];
	for (const { id } of stores.chatStore.listChats()) {
		const record = stores.chatStore.getChat(id);
		if (record) chats.push({ id: record.id, kind: record.kind, messages: record.messages });
	}
	return studySummary(chats, {
		now,
		timeZone,
		onBrokenChat: (chatId, error) => console.error(`[study summary] skipped chat ${chatId}: its messages cannot be read`, error),
	});
}
