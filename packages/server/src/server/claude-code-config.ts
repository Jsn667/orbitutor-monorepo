import { getClaudeBinary } from "../agent/claude-code/binary.ts";
import { stores } from "../../../../apps/desktop/src/server/hosted/active-stores.ts";
import { hostedCapabilityOn } from "../../../../apps/desktop/src/server/hosted/capabilities.ts";

/** Fresh admission state, not a process-wide cache. Existing runs retain
 * their engines; only new chat/job/extraction/compaction admissions consult it. */
export function claudeCodeEnabled(): boolean {
	if (!hostedCapabilityOn("claudeCode")) return false; // Out of web v1 (WS7).
	return stores.settingsStore.readSettings()?.claudeCode?.enabled === true;
}

/** Installation/opt-in availability only, never authenticated readiness. */
export function claudeCodeAvailable(): boolean {
	return claudeCodeEnabled() && getClaudeBinary() !== null;
}
