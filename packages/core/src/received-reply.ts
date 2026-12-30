/** A reply that another device sent, as a provider gets it (ADR 0005, section 9). */
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { RECEIVED_MODEL } from "./contracts/chat.ts";

/**
 * It goes out as a reply of another model, with no thinking. The thinking can
 * be false, and one gateway forwards it as it is.
 */
export const asOtherModel = (reply: AssistantMessage): AssistantMessage => ({ ...reply, model: RECEIVED_MODEL, content: reply.content.filter((block) => block.type !== "thinking") });

/**
 * A picture that the other device could not send has an id and no bytes. A
 * provider refuses a message with such a block, so the model gets a short text.
 */
export function withPictureNotes(message: Message): Message {
	const { content } = message as { content: unknown };
	if (!Array.isArray(content)) return message;
	const isLost = (block: { type?: string; data?: unknown }) => block?.type === "image" && !block.data;
	return content.some(isLost) ? ({ ...message, content: content.map((block) => (isLost(block) ? { type: "text", text: LOST_PICTURE_TEXT } : block)) } as Message) : message;
}
export const LOST_PICTURE_TEXT = "[A picture was here. It is not available on this device.]";
