/**
 * The chats as the lesson code of this phone writes them (ADR 0005, section 3):
 * each new message gets the mark `madeOn: "phone"`. A message that the lesson
 * already has keeps its own mark, because it can come from a computer.
 */
import type { LhMessage } from "@/lib/shared";
import type { LocalChatStore } from "@/store/chat-store";

export function phoneChats(chats: LocalChatStore): LocalChatStore {
	return {
		...chats,
		saveMessages(id, messages) {
			const known = new Set(chats.getChat(id)?.messages.map((m) => m.id));
			chats.saveMessages(
				id,
				messages.map((m): LhMessage => (known.has(m.id) ? m : { ...m, madeOn: "phone" })),
			);
		},
	};
}
