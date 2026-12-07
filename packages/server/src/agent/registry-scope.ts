/**
 * How the agent layer's globalThis registries (job aborts, extraction runs,
 * the audit lock, worker admission) resolve their state. The agent layer never
 * imports the server, so the server injects the resolver:
 * src/server/hosted/tenant.ts installs one that returns the current user's
 * state in hosted mode and `globalThis[key]` on desktop.
 *
 * Not installed: `globalThis[key]`, as before. In hosted mode
 * (ORBITUTOR_HOSTED=1) a registry reached before the resolver is installed
 * throws rather than share state between users.
 */

export interface RegistryScope {
	/** The registry state for `key` (hosted: the current user's). */
	state<T>(key: string | symbol, create: () => T): T;
	/** Whether state is per user (hosted mode). */
	scoped(): boolean;
}

const SCOPE_KEY = Symbol.for("lh.agent.registry-scope.v1");
const scopeGlobal = globalThis as typeof globalThis & { [SCOPE_KEY]?: RegistryScope };

const hostedEnv = () => process.env.ORBITUTOR_HOSTED === "1";

/** Installed by the server (src/server/hosted/tenant.ts). */
export function configureRegistryScope(scope: RegistryScope): void {
	scopeGlobal[SCOPE_KEY] = scope;
}

/** A registry's state for `key`. */
export function registryState<T>(key: string | symbol, create: () => T): T {
	const scope = scopeGlobal[SCOPE_KEY];
	if (scope) return scope.state(key, create);
	if (hostedEnv()) throw new Error("Registry scope is not configured: hosted registries require src/server/hosted/tenant.ts");
	const g = globalThis as unknown as Record<string | symbol, T | undefined>;
	return (g[key] ??= create());
}

/** Whether registry state is per user (hosted mode). */
export function registriesScoped(): boolean {
	return scopeGlobal[SCOPE_KEY]?.scoped() ?? hostedEnv();
}
