import { NewSessionPage } from "@orbitutor/ui/pages/new-session.tsx";
import { readSettingsRecord } from "@orbitutor/server/server/index.ts";
import { withPageUser } from "../../../src/server/hosted/index.ts";

export const dynamic = "force-dynamic";

/** "+ New session" (body: @orbitutor/ui/pages/new-session.tsx). Static segment
 * beats the dynamic [id] route — "new" is never a chat id. */
export default async function Page({
	searchParams,
}: {
	searchParams: Promise<{ mode?: string }>;
}) {
	const { mode } = await searchParams;
	const record = await withPageUser(readSettingsRecord);
	return <NewSessionPage record={record} mode={mode} />;
}
