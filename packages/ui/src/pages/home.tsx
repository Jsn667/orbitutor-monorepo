import { resolveSettings, slotsConfigured, type UserSettings } from "@orbitutor/core";
import { Home } from "#ui/components/home.tsx";

/** The home page body: the app's page reads the settings record (per
 * navigation, server-side) and passes it in. */
export function HomePage({ record }: { record: UserSettings | null }) {
	// First-run gate (model-slots wave): chats cannot start until the user
	// has picked all three slots — the dock shows the CTA while the raw
	// record's models section lacks any slot pin.
	// GRAPH RENDERING (owner, 2026-10-06): off = the home's main view is
	// the chains view. Resolved through the one core resolver (missing
	// section / absent key → factory default on); re-read per navigation.
	const rendering = resolveSettings(record ?? null).graph.rendering;
	return (
		<Home initialConfigured={slotsConfigured(record?.models)} rendering={rendering} />
	);
}
