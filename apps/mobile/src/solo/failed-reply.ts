import { newMessageId, type ChatRecord, type LhMessage } from "@/lib/shared";

/** The saved text of a reply that stopped with the app. */
export const REPLY_STOPPED = "The reply stopped before it was complete.";

/** A failed reply, so the learner can try again. */
export function failedReply(record: ChatRecord): LhMessage {
	const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
	return {
		id: newMessageId(),
		role: "assistant",
		api: "openai-responses",
		provider: "chatgpt",
		model: record.settings?.model?.id ?? "unknown",
		content: [],
		stopReason: "error",
		errorMessage: REPLY_STOPPED,
		timestamp: Date.now(),
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: zero },
	} as unknown as LhMessage;
}
