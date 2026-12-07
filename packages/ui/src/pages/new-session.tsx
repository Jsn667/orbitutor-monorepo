import { slotsConfigured, type UserSettings } from "@orbitutor/core";
import { NewSession } from "#ui/components/new-session.tsx";

/**
 * The draft view behind "+ New session" (owner, 2026-09-13): NO session is
 * created until the first message is sent — the view is a sessionless empty
 * chat; on send it creates the chat (title = that message) and redirects to
 * the real page, whose initialPrompt path delivers the message as turn 1.
 *
 * The draft's model control binds the STRONG SLOT (the new-session
 * default); the session the first send creates is stamped from it
 * server-side (per-session models, owner 2026-09-28).
 */
export function NewSessionPage({ record, mode }: { record: UserSettings | null; mode: string | undefined }) {
	return (
		<NewSession
			initialConfigured={slotsConfigured(record?.models)}
			mode={mode === "practice" ? "practice" : "teach"}
		/>
	);
}
