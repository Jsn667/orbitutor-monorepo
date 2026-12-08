/**
 * The web app's boot (WS14): the one place that configures every seam.
 * instrumentation.ts calls `bootHosted()` once per server process, after
 * installing the server package's hooks (hooks.ts).
 *
 *  1. Refuse a bad environment: machine-wide model keys or proxies (WS4), a
 *     test-only sign-in provider in production (WS1), no-login mode off a
 *     loopback BETTER_AUTH_URL (no-login.ts), no scratch root (WS6).
 *  2. Scope the event bus by user (WS5) and install the per-user Models
 *     source (WS4).
 *  3. One app-role pool for user data and uploads; leases keep their own
 *     small pool (lease.ts) so renewals never queue behind data writes.
 *  4. The Postgres user-data loader (WS2a) fenced by this process's lease
 *     (WS3), with blobs and scratch dirs from WS6, plus the plugin-data
 *     restore and the load/unload lifecycle (lifecycle.ts).
 *  5. The SIGTERM drain (WS3) and the account purge sweeper (WS11).
 *
 * The plugin runtime is not started here: there is no user at boot. Each
 * user's runtime starts when their data loads (lifecycle.ts).
 */
import pg from "pg";
import { createPgUserDataLoader } from "./pg/user-data-loader.ts";
import { configureAccountPool, startPurgeSweeper } from "./account.ts";
import { assertHostedAuthConfig } from "./auth-providers.ts";
import { blobsFor } from "./blobs.ts";
import { requireEnv } from "./env.ts";
import { ensureHostedEventScope } from "./event-scope.ts";
import { installHostedHooks } from "./hooks.ts";
import { leaseFence } from "./lease.ts";
import { NO_LOGIN_ENV, noLoginEnabled } from "./no-login.ts";
import { onQueueDead, onUserLoaded, userUnloadHooks, withPluginRestore } from "./lifecycle.ts";
import { configureUnloadHooks, heldEpoch } from "./ownership.ts";
import { configureUserRecovery } from "./recovery.ts";
import { scratchRoot, userScratchDir } from "./scratch.ts";
import { installHostedSecrets } from "./secrets.ts";
import { installShutdownHandler } from "./shutdown.ts";
import { configureUploadsPool } from "./uploads.ts";
import { configureUserDataLoader } from "./user-data.ts";

interface BootGlobal { __lhHostedBoot?: { pool: pg.Pool } }
const bootGlobal = globalThis as typeof globalThis & BootGlobal;

/** The epoch the loader builds the user's write queue at: the lease is
 * claimed before the load, so a missing epoch is a bug, never a default. */
function epochFor(userId: string): number {
	const epoch = heldEpoch(userId);
	if (epoch === undefined) throw new Error("No lease is held for the user being loaded");
	return epoch;
}

/** Configure every hosted seam (idempotent within a process). */
export function bootHosted(): void {
	if (bootGlobal.__lhHostedBoot) return;
	installHostedHooks(); // already done by instrumentation.ts before this module loaded
	installHostedSecrets(); // assertHostedBootEnv(), then the per-user Models source
	assertHostedAuthConfig();
	if (noLoginEnabled()) console.warn(`[auth] ${NO_LOGIN_ENV}=1: no sign-in; every request is the one staging user`);
	scratchRoot(); // ORBITUTOR_SCRATCH_DIR must be set
	ensureHostedEventScope();

	const pool = new pg.Pool({ connectionString: requireEnv("DATABASE_URL") });
	pool.on("error", (error) => console.error("[hosted] idle Postgres client error:", error));
	configureUploadsPool(pool);
	configureAccountPool(pool);
	configureUserDataLoader(withPluginRestore(createPgUserDataLoader({
		pool,
		fence: leaseFence,
		blobsFor: (userId) => blobsFor(userId),
		epochFor,
		scratchDirFor: (userId) => userScratchDir(userId),
		onQueueDead: (userId, error) => void onQueueDead(userId, error),
	})));
	configureUserRecovery(onUserLoaded);
	configureUnloadHooks(userUnloadHooks);
	installShutdownHandler();
	startPurgeSweeper(); // blob purges left by a crashed machine resume (WS11)
	bootGlobal.__lhHostedBoot = { pool };
}
