/**
 * Per-user crash recovery (WS3). On desktop, instrumentation.ts runs the
 * boot-time recovery once per process: the plugin runtime's task-record sweep
 * and plugin job-recovery seam (initializePlugins). When hosted there is no
 * user at boot, so instrumentation skips it, and ownership.ts runs this hook
 * inside `runAsUser` right after the user's data loads on this machine (first
 * request, lease takeover, restart). It also runs the stale-job sweep
 * (recoverStaleJobs), which re-delivers or re-spawns the jobs the previous
 * owner left running.
 *
 * Failures are logged, never thrown: as on desktop, a recovery failure must
 * not block access to the user's data.
 */
import type { UserContext } from "./user-context.ts";

export type UserRecovery = (ctx: UserContext) => Promise<void>;

interface RecoveryGlobal { __lhHostedRecovery?: { recover?: UserRecovery } }
const recoveryGlobal = (globalThis as typeof globalThis & RecoveryGlobal).__lhHostedRecovery ??= {};

/** The default recovery: plugin initialization (task-record sweep, job
 * recovery seam), then the stale-job sweep. Must run inside runAsUser(ctx). */
export const defaultUserRecovery: UserRecovery = async () => {
	try {
		const { initializePlugins } = await import("@orbitutor/server/server/plugins.ts");
		await initializePlugins();
	} catch (error) {
		console.error("[recovery] plugin initialization failed; plugin management will report the error:", error);
	}
	try {
		const { recoverStaleJobs } = await import("@orbitutor/server/server/jobs.ts");
		recoverStaleJobs();
	} catch (error) {
		console.error("[recovery] stale-job sweep failed:", error);
	}
};

/** Replace the recovery (tests; WS5 when the plugin runtime becomes per user). */
export function configureUserRecovery(recover: UserRecovery | undefined): void {
	recoveryGlobal.recover = recover;
}

/** Run the user's recovery. Call inside runAsUser(ctx). Never throws. */
export async function recoverUserAfterLoad(ctx: UserContext): Promise<void> {
	try {
		await (recoveryGlobal.recover ?? defaultUserRecovery)(ctx);
	} catch (error) {
		console.error("[recovery] user recovery failed:", error);
	}
}
