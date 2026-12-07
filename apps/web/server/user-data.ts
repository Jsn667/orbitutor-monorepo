/**
 * The loaded-user registry of hosted mode. A user's data is loaded into memory
 * once (WS2's Postgres loader, under WS3's lease) and served from here; the
 * delegating `stores` resolve to `getLoadedUserData(requireUser().userId).stores`.
 *
 * The loader is injected (`configureUserDataLoader`) so this file stays free of
 * Postgres. Anchored on globalThis: Next compiles route modules separately.
 */
import type { Stores } from "./active-stores.ts";

export interface UserData {
	/** The user's in-memory stores (sync ports, write-behind to Postgres). */
	stores: Stores;
	/** The user's scratch directory on this machine (WS6). */
	scratchDir: string;
	/** Resolve once every write so far is confirmed in Postgres. */
	flush(): Promise<void>;
	/** Release the user's resources on this machine (eviction, shutdown). */
	dispose(): Promise<void>;
}

export type UserDataLoader = (userId: string) => Promise<UserData>;

interface Registry {
	loaded: Map<string, UserData>;
	/** UserData objects whose user was deleted (account deletion): nothing of
	 * theirs is flushed any more. */
	deleted?: WeakSet<UserData>;
	loading: Map<string, Promise<UserData>>;
	loader?: UserDataLoader;
}
const registryGlobal = globalThis as typeof globalThis & { __lhHostedUserData?: Registry };
const registry: Registry = registryGlobal.__lhHostedUserData ??= { loaded: new Map(), loading: new Map() };

/** Install the loader `ensureUserData` uses (WS2/WS3; tests use an in-memory one). */
export function configureUserDataLoader(loader: UserDataLoader | undefined): void {
	registry.loader = loader;
}

/** Mark a user's data as loaded on this machine. */
export function registerUserData(userId: string, data: UserData): void {
	registry.loaded.set(userId, data);
}

/** Remove a user from the registry without flushing or disposing (callers do that). */
export function unregisterUserData(userId: string): boolean {
	return registry.loaded.delete(userId);
}

/** The user's loaded data. Throws when it is not loaded: access fails closed. */
export function getLoadedUserData(userId: string): UserData {
	const data = registry.loaded.get(userId);
	if (!data) throw new Error("User data is not loaded on this machine");
	return data;
}

/** The user's data, loading it once through the configured loader when needed.
 * Concurrent callers share one load. */
export function ensureUserData(userId: string): Promise<UserData> {
	const loaded = registry.loaded.get(userId);
	if (loaded) return Promise.resolve(loaded);
	const pending = registry.loading.get(userId);
	if (pending) return pending;
	const loader = registry.loader;
	if (!loader) return Promise.reject(new Error("No user data loader is configured"));
	const load: Promise<UserData> = Promise.resolve()
		.then(() => loader(userId))
		.then((data) => {
			registry.loaded.set(userId, data);
			return data;
		})
		.finally(() => {
			if (registry.loading.get(userId) === load) registry.loading.delete(userId);
		});
	registry.loading.set(userId, load);
	return load;
}

/** Account deletion (WS11): mark the user's loaded data as belonging to a
 * deleted user, so withUser does not flush it after the deleting request
 * (its queue is closed, or died, and its rows are gone). */
export function markUserDataDeleted(data: UserData): void {
	(registry.deleted ??= new WeakSet()).add(data);
}

/** True when `data` belongs to a deleted user (markUserDataDeleted). */
export function isUserDataDeleted(data: UserData): boolean {
	return registry.deleted?.has(data) ?? false;
}
