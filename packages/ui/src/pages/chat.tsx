import { slotsConfigured, type ChatRecord, type UserSettings } from "@orbitutor/core";
import { Chat } from "#ui/components/chat.tsx";

/** What the app's chat page reads on the server (as the signed-in user when
 * hosted) for one chat. */
export interface ChatPageView {
	chat: ChatRecord;
	/** The persistent setup CTA's seed (BYOK, owner 2026-09-22): slotsConfigured
	 * over the settings record, server-read — the same gate home/new read. The
	 * server's 503 stays the truth; this only decides whether the pill rides. */
	record: UserSettings | null;
	failure: string | undefined;
	/** The lesson is a version of another device, so it never continues by itself. */
	waitsForLearner: boolean;
	inFlight: boolean;
	compacting: boolean;
}

export function ChatPage({ view, prompt }: { view: ChatPageView; prompt: string | undefined }) {
	const { chat, record } = view;
	return (
		<Chat
			key={chat.id}
			chatId={chat.id}
			title={chat.title}
			kind={chat.kind ?? "teach"}
			practiceSource={chat.practiceSource}
			// Wave D: the record IS native agent history — the client view is
				// derived app-side (core/view.ts projectView; GET serves the same
				// native messages).
				initialMessages={chat.messages}
			initialError={view.failure}
			waitsForLearner={view.waitsForLearner}
			initialConfigured={slotsConfigured(record?.models)}
			initialPrompt={prompt}
			// A teacher turn that outlived its client: the remounted view must
			// attach (busy shimmer + poll), never resurrect the stale record.
			initiallyInFlight={view.inFlight}
			initiallyCompacting={view.compacting}
		/>
	);
}
