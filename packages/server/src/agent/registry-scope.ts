/**
 * How the in-process registries (turn runs and liveness, the wake pipeline,
 * job aborts, extraction runs, the audit lock, compaction, parked
 * dismissals, side-chat runs, plugin worker activity, worker admission)
 * resolve their state (HOOKS.md, group 3). An app that serves several users
 * from one process installs a scope at boot (`configureRegistryScope`) that
 * returns the current user's state; another user's chatId/jobId is then
 * simply absent.
 *
 * Not installed (the desktop): `globalThis[key]`, created once, exactly the
 * object the registry used before (tests that read or replace
 * `globalThis.__lhTurnRuns` & co. keep working); closure-held state is one
 * instance; `eachRegistryScope` runs its body once.
 *
 * Lives in the agent layer so both layers use it (server → agent is the
 * lawful direction).
 */

export interface RegistryScope {
	/** The registry state for `key` (scoped: the current scope's). */
	state<T>(key: string | symbol, create: () => T): T;
	/** Whether state is per scope right now. */
	scoped(): boolean;
	/** Closure-held state for one service instance, identified by `token`
	 *  (used while `scoped()`; absent: one instance). */
	local?<T>(token: object, create: () => T): T;
	/** Run `body` once per scope that has state, inside that scope (used
	 *  for callbacks of machine-wide sources; absent: once). */
	each?(body: () => void): void;
}

const SCOPE_KEY = Symbol.for("lh.agent.registry-scope.v1");
const scopeGlobal = globalThis as typeof globalThis & { [SCOPE_KEY]?: RegistryScope };

/** Install (or with `undefined` remove) the app's registry scope. */
export function configureRegistryScope(scope: RegistryScope | undefined): void {
	scopeGlobal[SCOPE_KEY] = scope;
}

/** The default state of `key`: `globalThis[key]`, created once. */
export function globalRegistryState<T>(key: string | symbol, create: () => T): T {
	const g = globalThis as unknown as Record<string | symbol, T | undefined>;
	return (g[key] ??= create());
}

/** A registry's state for `key`. */
export function registryState<T>(key: string | symbol, create: () => T): T {
	const scope = scopeGlobal[SCOPE_KEY];
	return scope ? scope.state(key, create) : globalRegistryState(key, create);
}

/** Whether registry state is per scope (per user). */
export function registriesScoped(): boolean {
	return scopeGlobal[SCOPE_KEY]?.scoped() ?? false;
}

/** Closure-held registry state for one service instance (for example the
 * side-chat service's run map): one instance by default, one per scope
 * while the installed scope is scoped. */
export function registryLocal<T>(create: () => T): () => T {
	const token = {};
	let unscoped: T | undefined;
	return () => {
		const scope = scopeGlobal[SCOPE_KEY];
		if (scope?.local && scope.scoped()) return scope.local(token, create);
		return (unscoped ??= create());
	};
}

/** Run `body` once per scope with registry state (each inside its scope),
 * or once when no scope is installed. */
export function eachRegistryScope(body: () => void): void {
	const scope = scopeGlobal[SCOPE_KEY];
	if (scope?.each) scope.each(body);
	else body();
}
