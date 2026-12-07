/**
 * Per-user state for the in-process registries (web app WS5).
 *
 * The turn, wake, job-abort, extraction, compaction, dismissal and plugin
 * registries hold live state keyed by chatId/jobId on globalThis. Hosted mode
 * serves many users from one process, so each registry resolves its state
 * through `tenantGlobal(key, create)`:
 *
 *  - desktop (ORBITUTOR_HOSTED unset): `globalThis[key]`, created once, exactly
 *    the object the registry used before (tests that read or replace
 *    `globalThis.__lhTurnRuns` & co. keep working);
 *  - hosted: the current user's own instance (`requireUser()`): another
 *    user's chatId/jobId is simply absent, so every lookup fails closed. No
 *    user context throws, like every other hosted access.
 *
 * AsyncLocalStorage follows promises, timers, immediates and microtasks, so
 * work a request starts keeps its user. Callbacks fired by machine-wide
 * sources (event listeners, subscription watchers) re-enter each user with
 * `eachTenant`, using the last context that user's requests ran with.
 *
 * Anchored on globalThis: Next compiles route modules separately.
 * Installed in the server package by hooks.ts (`hostedRegistryScope`).
 */
import { globalRegistryState, type RegistryScope } from "@orbitutor/server/agent/registry-scope.ts";
import { isHosted } from "./mode.ts";
import { requireUser, runAsUser, type UserContext } from "./user-context.ts";

type SlotKey = string | symbol | object;
interface TenantRegistry {
	/** userId → (registry key → that user's state). */
	users: Map<string, Map<SlotKey, unknown>>;
	/** userId → the latest context a registry was reached with. */
	contexts: Map<string, UserContext>;
}

const registryGlobal = globalThis as typeof globalThis & { __lhTenantState?: TenantRegistry };
const registry: TenantRegistry = registryGlobal.__lhTenantState ??= { users: new Map(), contexts: new Map() };

function userSlot<T>(key: SlotKey, create: () => T): T {
	const ctx = requireUser();
	let slots = registry.users.get(ctx.userId);
	if (!slots) registry.users.set(ctx.userId, slots = new Map());
	registry.contexts.set(ctx.userId, ctx);
	if (!slots.has(key)) slots.set(key, create());
	return slots.get(key) as T;
}

/** A globalThis-anchored registry's state: `globalThis[key]` on desktop, the
 * current user's instance when hosted. */
export function tenantGlobal<T>(key: string | symbol, create: () => T): T {
	if (isHosted()) return userSlot(key, create);
	return globalRegistryState(key, create);
}

/** Closure-held per-user state for one service instance (for example the
 * side-chat service's run map): one instance on desktop, one per user when
 * hosted. */
export function tenantLocal<T>(create: () => T): () => T {
	const token = {};
	let desktop: T | undefined;
	return () => (isHosted() ? userSlot(token, create) : (desktop ??= create()));
}

/** Run `body` once per user that has registry state (hosted), as that user;
 * once with no user on desktop. One user's failure does not stop the others. */
export function eachTenant(body: () => void): void {
	if (!isHosted()) {
		body();
		return;
	}
	for (const ctx of [...registry.contexts.values()]) {
		try {
			runAsUser(ctx, body);
		} catch (err) {
			console.error("[tenant] per-user callback failed:", err);
		}
	}
}

/** The latest context `userId`'s registry state was reached with, if any. */
export function tenantContext(userId: string): UserContext | undefined {
	return registry.contexts.get(userId);
}

/** Drop every registry's state for `userId` (eviction). Callers abort live
 * work first (`disposeUserRuntime` in user-runtime.ts). */
export function dropTenantState(userId: string): void {
	registry.users.delete(userId);
	registry.contexts.delete(userId);
}

/** The registry scope hooks.ts installs in the server package
 * (`configureRegistryScope`, packages/server/HOOKS.md): every server and
 * agent registry resolves through the per-user state above. */
export const hostedRegistryScope: RegistryScope = {
	state: tenantGlobal,
	scoped: isHosted,
	local: (token, create) => userSlot(token, create),
	each: eachTenant,
};
