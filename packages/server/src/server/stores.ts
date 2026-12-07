/**
 * THE COMPOSITION ROOT for storage — the single place concrete store
 * adapters are wired. Everything else (core, services, agents) codes against
 * the port types in core/ports.ts and receives instances through this
 * module. The adapters themselves are wired in active-stores.ts
 * (re-exported here), whose store scope an app may replace at boot.
 */

import { stores, storesPerRequest } from "./active-stores.ts";
import { resolveSettings, type EffectiveSettings } from "@orbitutor/core/settings-resolution";
import { syncCustomProvider } from "./custom-provider.ts";
import { configureWorkerRequestAdmission } from "../agent/worker-request-admission.ts";
/** The wired adapters, as delegating objects (active-stores.ts): the fs
 * adapters by default, the installed store scope's otherwise. Satisfies
 * core/graph.ts's GraphDeps structurally. */
export { stores, activeStores, configureStoreScope, type StoreScope, type Stores } from "./active-stores.ts";

/**
 * The resolved view of the settings record (core/settings-resolution.ts):
 * every knob concrete over its factory default — EXCEPT MODELS (BYOK all
 * the way down, owner 2026-09-22): no factory pins exist, so unset model
 * slots resolve to null and per-need refusal gates fire downstream. Read
 * fresh on every call — the record is a small file and turns are rare, so
 * no caching layer (stale toggles after a settings PUT would be worse).
 */
export function effectiveSettings(): EffectiveSettings {
	return resolveSettings(stores.settingsStore.readSettings());
}

// Runtime policy is supplied at the composition root, never imported by agents.
configureWorkerRequestAdmission(() => effectiveSettings().agent.workerRequestConcurrency);

// Boot: register the custom endpoint (when configured) into piModels(); the
// POST /api/custom-provider route re-syncs after every connect. Per-request
// stores have no machine-wide endpoint (each user's lives in their own models).
if (!storesPerRequest()) syncCustomProvider();
