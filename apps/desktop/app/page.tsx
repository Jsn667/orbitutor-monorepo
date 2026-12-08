import { HomePage } from "@orbitutor/ui/pages/home.tsx";
import { readSettingsRecord } from "@orbitutor/server/server/index.ts";

// Dynamic: the configured state is server-rendered into the page (the
// setup CTA's truth on the first frame), and every navigation re-reads
// the record (dynamic routes aren't cached client-side).
export const dynamic = "force-dynamic";

export default function Page() {
	return <HomePage record={readSettingsRecord()} />;
}
