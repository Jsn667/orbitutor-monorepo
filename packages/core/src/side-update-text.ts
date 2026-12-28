/**
 * The text that the teacher reads for one update of a side conversation. The
 * sync makes the same text again, to compare it (ADR 0005, section 9).
 */
import type { SideChatMessage } from "./contracts/chat.ts";

/** How an update differs from the text that the teacher has already. */
export const SIDE_UPDATE_KINDS = ["", " (reply status update)", " (continued reply)", " (updated wording of the earlier reply)"] as const;
/** The state of a helper reply, after its text. */
export const SIDE_UPDATE_STATES = {
	pending: "\n[This helper reply is still generating; later text will arrive in a subsequent update.]",
	stopped: "\n[The learner stopped this helper reply; it is incomplete.]",
	failed: "\n[This helper reply failed or was interrupted; any recorded text is incomplete.]",
	complete: "\n[This helper reply is now complete.]",
	none: "",
} as const;
interface SideUpdate {
	threadId: string;
	role: SideChatMessage["role"];
	text: string;
	quotes: readonly string[];
	kind: (typeof SIDE_UPDATE_KINDS)[number];
	state: (typeof SIDE_UPDATE_STATES)[keyof typeof SIDE_UPDATE_STATES];
}
/** The text that the teacher reads for one update of a side conversation. */
export function sideUpdateText({ threadId, role, text, quotes, kind, state }: SideUpdate): string {
	const quoted = quotes.map((quote) => `Quoted tutor passage:\n${quote}`).join("\n\n");
	return `Recorded learner–helper conversation update\nConversation: ${threadId}\n\n${quoted ? `${quoted}\n\n` : ""}${role === "user" ? "Learner" : "Helper"}${kind}:\n${text}${state}\n\nEnd of recorded learner–helper conversation update.`;
}
