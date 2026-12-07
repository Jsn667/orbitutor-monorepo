/**
 * Hosted stores (WS0): the store scope this app installs in the server
 * package (`configureStoreScope`, packages/server/HOOKS.md) from hooks.ts.
 *
 *  - Desktop (ORBITUTOR_HOSTED unset): the fs singletons, exactly as before.
 *  - Hosted: the current user's in-memory stores
 *    (`getLoadedUserData(requireUser().userId).stores`). With no user context,
 *    or a user whose data is not loaded, every call throws (fail closed).
 *
 * The package's types and delegating stores are re-exported, so hosted code
 * and its tests keep one import.
 */
import { desktopStores, type StoreScope, type Stores } from "@orbitutor/server/server/active-stores.ts";
import { isHosted } from "./mode.ts";
import { requireUser } from "./user-context.ts";
import { getLoadedUserData } from "./user-data.ts";

export { desktopStores, safePluginDataDirectory, stores, writeFileAtomicSync, type Stores } from "@orbitutor/server/server/active-stores.ts";

/** The stores for this call: the fs adapters on desktop, the current user's
 * when hosted. Throws when hosted and there is no loaded user. */
export function activeStores(): Stores {
	if (!isHosted()) return desktopStores;
	return getLoadedUserData(requireUser().userId).stores;
}

/** Installed by hooks.ts. Hosted stores exist only inside a request, so the
 * package's import-time reads of stored data are skipped. */
export const hostedStoreScope: StoreScope = { current: activeStores, perRequest: isHosted };
