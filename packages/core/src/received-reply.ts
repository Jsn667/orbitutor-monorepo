/** A reply that another device sent, as a provider gets it (ADR 0005, section 9). */
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { RECEIVED_MODEL } from "./contracts/chat.ts";

/**
 * It goes out as a reply of another model, with no thinking. The thinking can
 * be false, and one gateway forwards it as it is.
 */
export const asOtherModel = (reply: AssistantMessage): AssistantMessage => ({ ...reply, model: RECEIVED_MODEL, content: reply.content.filter((block) => block.type !== "thinking") });
