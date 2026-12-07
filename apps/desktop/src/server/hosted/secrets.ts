/**
 * Hosted-mode key wiring (WS4). Per-user keys live encrypted in Postgres
 * (src/store/pg/auth.ts) and decrypted only in the user's loaded stores; this
 * module connects them to the model engines and refuses an environment that
 * could leak machine-wide credentials into user requests.
 *
 * - `assertHostedBootEnv`: hosted mode refuses to start while a model
 *   provider key (`AUTH_PROVIDER_ENV_VARS`) or a proxy variable is set. pi-ai
 *   falls back to process.env for some provider settings, and a proxy would
 *   see every user's key. The error names the variable, never its value.
 * - `installHostedSecrets`: the guard, then the per-user Models source for
 *   src/agent/models.ts (keys read from the current user's stores only).
 * - `releaseUserSecrets`: drop a user's Models collection on eviction.
 */
import { AUTH_PROVIDER_ENV_VARS } from "@orbitutor/core/auth-keys";
import { configureHostedModels, evictHostedModels } from "@orbitutor/server/agent/models.ts";
import { requireUser } from "./user-context.ts";
import { getLoadedUserData } from "./user-data.ts";

/** Proxy variables hosted mode refuses (both spellings HTTP clients read). */
export const HOSTED_FORBIDDEN_PROXY_ENV_VARS = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"] as const;

export class HostedBootEnvError extends Error {
	constructor(readonly variable: string) {
		super(`Hosted mode refuses to start: ${variable} is set`);
		this.name = "HostedBootEnvError";
	}
}

/** Throw if any forbidden variable is set (even empty). Names only, never values. */
export function assertHostedBootEnv(env: Readonly<Record<string, string | undefined>> = process.env): void {
	for (const name of [...[...AUTH_PROVIDER_ENV_VARS].sort(), ...HOSTED_FORBIDDEN_PROXY_ENV_VARS]) {
		if (env[name] !== undefined) throw new HostedBootEnvError(name);
	}
}

/** The current user's provider key. Fails closed: no user, another user, or a
 *  user whose data is not loaded all throw. */
function credential(userId: string, name: string): string | undefined {
	if (requireUser().userId !== userId) throw new Error("Model credentials belong to another user");
	return getLoadedUserData(userId).stores.authStore.authVars()[name];
}

/** Boot step of hosted mode (idempotent): env guard, then the per-user Models source. */
export function installHostedSecrets(): void {
	assertHostedBootEnv();
	configureHostedModels({ requireUserId: () => requireUser().userId, credential });
}

/** Release a user's in-memory model state (call on eviction, with their data). */
export function releaseUserSecrets(userId: string): void {
	evictHostedModels(userId);
}
