import { notFound } from "next/navigation";
import { ChatPage } from "@orbitutor/ui/pages/chat.tsx";
import { compactionInFlight, getChat, isTurnRunning, readSettingsRecord, turnFailure, waitsForLearner } from "@orbitutor/server/server/index.ts";
import { withPageUser } from "../../../server/index.ts";

export const dynamic = "force-dynamic";

export default async function Page({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string }>;
}) {
	const [{ id }, { prompt }] = await Promise.all([params, searchParams]);
	// Every read below runs as the signed-in user (withPageUser): another
	// user's chat id is simply not found.
	const view = await withPageUser(() => {
		const chat = getChat(id);
		if (!chat) return null;
		return {
			chat,
			waitsForLearner: waitsForLearner(chat),
			record: readSettingsRecord(),
			failure: turnFailure(chat.id),
			inFlight: isTurnRunning(chat.id),
			compacting: compactionInFlight(chat.id),
		};
	});
	if (!view) notFound();
	return <ChatPage view={view} prompt={prompt} />;
}
