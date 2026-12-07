/**
 * Per-user runtime lifecycle hooks for hosted mode (web app WS5), for the
 * user-data loader and WS3's eviction / stale-epoch / shutdown paths.
 *
 *  - `initializeUserRuntime(ctx)`: at user load, after the user's data is
 *    registered. Creates the user's plugin runtime and waits for its startup
 *    (recovery sweep + activation), as `instrumentation.ts` does for the
 *    desktop's single runtime.
 *  - `disposeUserRuntime(userId)`: before the user's data is flushed and
 *    unregistered. Aborts the user's running turns, sub-agent jobs and
 *    extraction runs, disposes the plugin runtime, then drops every registry's
 *    state for the user (hosted/tenant.ts). Aborts are not awaited: a settle
 *    path that writes after the data is unloaded throws (fail closed).
 *
 * Desktop never calls these.
 */
import { abortAllExtractions } from "@orbitutor/server/agent/subagents/extraction.ts";
import { fireAllJobAborts } from "@orbitutor/server/agent/subagents/aborts.ts";
import { abortAllTurns } from "@orbitutor/server/server/turn-runs.ts";
import { disposeUserPlugins, initializePlugins } from "@orbitutor/server/server/plugins.ts";
import { runAsUser, type UserContext } from "./user-context.ts";
import { dropTenantState, tenantContext } from "./tenant.ts";

/** Create and start `ctx`'s plugin runtime (user load). */
export async function initializeUserRuntime(ctx: UserContext): Promise<void> {
	await runAsUser(ctx, () => initializePlugins());
}

/** Abort the user's live work, dispose their plugin runtime and forget their
 * registry state (eviction). Safe to call for a user with no state. */
export async function disposeUserRuntime(userId: string): Promise<void> {
	const ctx = tenantContext(userId);
	try {
		if (ctx) {
			runAsUser(ctx, () => {
				abortAllTurns();
				fireAllJobAborts();
				abortAllExtractions();
			});
		}
		await (ctx ? runAsUser(ctx, () => disposeUserPlugins(userId)) : disposeUserPlugins(userId));
	} finally {
		dropTenantState(userId);
	}
}
