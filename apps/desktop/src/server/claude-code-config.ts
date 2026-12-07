import { getClaudeBinary } from "../agent/claude-code/binary.ts";
import { stores } from "@orbitutor/server/server/active-stores.ts";
import { capabilityOn } from "@orbitutor/server/capabilities.ts";

/** Fresh admission state, not a process-wide cache. Existing runs retain
 * their engines; only new chat/job/extraction/compaction admissions consult it. */
export function claudeCodeEnabled(): boolean {
	if (!capabilityOn("claudeCode")) return false; // Turned off by the app (capabilities.ts).
	return stores.settingsStore.readSettings()?.claudeCode?.enabled === true;
}

/** Installation/opt-in availability only, never authenticated readiness. */
export function claudeCodeAvailable(): boolean {
	return claudeCodeEnabled() && getClaudeBinary() !== null;
}
