/**
 * THE COMPOSITION ROOT for storage — the single place concrete store
 * adapters are wired. Everything else (core, services, agents) codes against
 * the port types in core/ports.ts and receives instances through this
 * module. The adapters themselves are wired in hosted/active-stores.ts
 * (re-exported here), which also switches them per user in hosted mode.
 */

import { stores } from "../../../../apps/desktop/src/server/hosted/active-stores.ts";
import { isHosted } from "../../../../apps/desktop/src/server/hosted/mode.ts";
import { resolveSettings, type EffectiveSettings } from "@orbitutor/core/settings-resolution";
import { syncCustomProvider } from "./custom-provider.ts";
import { configureWorkerRequestAdmission } from "../agent/worker-request-admission.ts";
/** The wired adapters, as delegating objects (hosted/active-stores.ts): the fs
 * adapters on desktop, the current user's stores in hosted mode. Satisfies
 * core/graph.ts's GraphDeps structurally. */
export { stores, activeStores, type Stores } from "../../../../apps/desktop/src/server/hosted/active-stores.ts";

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
// POST /api/custom-provider route re-syncs after every connect. Hosted mode
// has no machine-wide endpoint (each user's lives in their own models, WS4).
if (!isHosted()) syncCustomProvider();
