/**
 * The per-user lifecycle of hosted mode (WS14): what happens when a user's
 * data is loaded on this machine and when it leaves (eviction, lease lost,
 * shutdown). boot.ts installs these steps into the loader, the recovery hook
 * (recovery.ts) and the ownership machine's unload hooks (ownership.ts).
 *
 * Load, in order:
 *   1. the Postgres loader builds the user's stores (WS2a);
 *   2. `restorePluginData` replaces the scratch plugin data with R2's (WS6),
 *      inside the loader, so no request sees the user before it is done;
 *   3. the data is registered (user-data.ts), then, in the recovery hook:
 *      `initializeUserRuntime` (WS5; the plugin runtime over
 *      `<scratch>/plugins`, see plugins.ts) and the WS3 recovery (stale jobs).
 *
 * Unload, one ordered path for all three causes (ownership.ts `dropUser`):
 *   1. `disposeUserRuntime` (abort turns, jobs, extraction; dispose plugins);
 *   2. `syncPluginData` (plugin files to R2)     ┐ skipped when the lease is
 *   3. flush (writes confirmed in Postgres)      ┘ lost: writes are fenced
 *   — the lease is released here (eviction, shutdown) —
 *   4. `releaseUserSecrets` (the user's Models collection, WS4);
 *   5. `disposeUserScratch` (the scratch dir, without a second sync);
 *   6. the user is unregistered and the write queue closed (ownership.ts).
 */
import { defaultUserRecovery } from "./recovery.ts";
import { disposeUserScratch, restorePluginData, syncPluginData } from "./scratch.ts";
import { releaseUserSecrets } from "./secrets.ts";
import { closeSseClients } from "./shutdown.ts";
import type { UserContext } from "./user-context.ts";
import type { UserDataLoader } from "./user-data.ts";
import { disposeUserRuntime, initializeUserRuntime } from "./user-runtime.ts";
import type { UnloadHooks } from "./ownership.ts";

/** Wrap a loader so the user's plugin data is restored from R2 before the
 * data is returned (and registered). A failed restore fails the load: a
 * later sync over an incomplete local copy would delete R2 objects. */
export function withPluginRestore(loader: UserDataLoader): UserDataLoader {
	return async (userId) => {
		const data = await loader(userId);
		try {
			await restorePluginData(userId, { scratchDir: data.scratchDir });
		} catch (error) {
			await data.dispose().catch(() => undefined);
			throw error;
		}
		return data;
	};
}

/** The recovery hook (configureUserRecovery): the user's plugin runtime,
 * then WS3's recovery (plugin task sweep, stale jobs). Runs inside
 * runAsUser(ctx) right after the user's data is registered. */
export async function onUserLoaded(ctx: UserContext): Promise<void> {
	try {
		await initializeUserRuntime(ctx);
	} catch (error) {
		console.error("[lifecycle] plugin runtime start failed; plugin management will report the error:", error);
	}
	await defaultUserRecovery(ctx);
}

/** The unload steps (see the file comment). */
export const userUnloadHooks: UnloadHooks = {
	async quiesce(userId, data, durable) {
		await disposeUserRuntime(userId);
		if (!durable) return;
		await syncPluginData(userId, { scratchDir: data.scratchDir });
		await data.flush();
	},
	async teardown(userId, data) {
		releaseUserSecrets(userId);
		await disposeUserScratch(userId, { scratchDir: data.scratchDir, sync: false });
	},
};

/** After the loader dropped a user whose write queue died (a failed write or
 * a fenced epoch): stop their work and forget their keys. The scratch dir is
 * left alone: the next load restores the plugin data over it. */
export async function onQueueDead(userId: string, error: unknown): Promise<void> {
	console.error("[lifecycle] a user's write queue failed; their data will reload from Postgres:", error);
	try { await disposeUserRuntime(userId); }
	catch (disposeError) { console.error("[lifecycle] disposing the user's runtime failed:", disposeError); }
	releaseUserSecrets(userId);
}

/** Account deletion (WS11), before the user's rows are deleted: close their
 * SSE streams, stop their work (the quiesce step without the plugin sync or
 * flush: nothing of a deleted user is kept) and forget their keys. The lease
 * stays held until the user row is gone; ownership's dispose then runs the
 * rest of the unload (scratch, unregister). */
export async function stopDeletedUserWork(userId: string): Promise<void> {
	closeSseClients(userId);
	try { await disposeUserRuntime(userId); }
	catch (error) { console.error("[lifecycle] stopping a deleted user's runtime failed:", error); }
	releaseUserSecrets(userId);
}
