import { notFound } from "next/navigation";
import { ChatPage } from "@orbitutor/ui/pages/chat.tsx";
import { compactionInFlight, getChat, isTurnRunning, readSettingsRecord, turnFailure, waitsForLearner, withoutMarks } from "@orbitutor/server/server/index.ts";

export const dynamic = "force-dynamic";

export default async function Page({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string }>;
}) {
	const [{ id }, { prompt }] = await Promise.all([params, searchParams]);
	const chat = getChat(id);
	if (!chat) notFound();
	const view = {
		chat: withoutMarks(chat),
		waitsForLearner: waitsForLearner(chat),
		record: readSettingsRecord(),
		failure: turnFailure(chat.id),
		inFlight: isTurnRunning(chat.id),
		compacting: compactionInFlight(chat.id),
	};
	return <ChatPage view={view} prompt={prompt} />;
}
