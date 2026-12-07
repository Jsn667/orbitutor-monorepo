import { notFound } from "next/navigation";
import { ChatPage } from "@orbitutor/ui/pages/chat.tsx";
import { compactionInFlight, getChat, isTurnRunning, readSettingsRecord, turnFailure } from "@orbitutor/server/server/index.ts";
import { withPageUser } from "../../../src/server/hosted/index.ts";

export const dynamic = "force-dynamic";

export default async function Page({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string }>;
}) {
	const [{ id }, { prompt }] = await Promise.all([params, searchParams]);
	// Hosted: every read below runs as the signed-in user (withPageUser).
	const view = await withPageUser(() => {
		const chat = getChat(id);
		if (!chat) return null;
		return {
			chat,
			record: readSettingsRecord(),
			failure: turnFailure(chat.id),
			inFlight: isTurnRunning(chat.id),
			compacting: compactionInFlight(chat.id),
		};
	});
	if (!view) notFound();
	return <ChatPage view={view} prompt={prompt} />;
}
