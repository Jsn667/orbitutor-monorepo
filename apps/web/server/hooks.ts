/**
 * The web app's implementations of the server package's hooks
 * (packages/server/HOOKS.md). `installHostedHooks()` runs once per process
 * before any other package module loads, right after the app's identity and
 * folders (app.ts `installWebApp`, which config.ts needs while it loads):
 * instrumentation.ts imports this module next, and the tests import
 * tests/helpers/hosted-hooks.ts first (after tests/helpers/app-basics.ts).
 * The web app always installs them; the desktop never does.
 *
 * Keep this module's import graph free of package modules with import-time
 * effects (stores.ts, keys.ts, plugins.ts, jobs.ts, …): they read the hooks
 * while they load. tests/hosted-hooks.test.ts checks it.
 */
import { configureCapabilityGate } from "@orbitutor/server/capabilities.ts";
import { configureModelsSource } from "@orbitutor/server/agent/models.ts";
import { configureRegistryScope } from "@orbitutor/server/agent/registry-scope.ts";
import { configureDemoBrowser } from "@orbitutor/server/agent/subagents/headless.ts";
import { configureFileScopeRequired } from "@orbitutor/server/agent/tools/file-access.ts";
import { configureStoreScope } from "@orbitutor/server/server/active-stores.ts";
import { configureApiRequestPolicy } from "@orbitutor/server/server/api-request-policy.ts";
import { configureFileAccessPolicy } from "@orbitutor/server/server/file-access.ts";
import { configureKeySource } from "@orbitutor/server/server/key-source.ts";
import { configureModelCatalogOrigin } from "@orbitutor/server/server/model-catalog-origin.ts";
import { configureModelFetch } from "@orbitutor/server/server/model-fetch.ts";
import { configureOwnershipGates } from "@orbitutor/server/server/ownership-gates.ts";
import { configurePluginScope } from "@orbitutor/server/server/plugin-scope.ts";
import { configureStreamScope } from "@orbitutor/server/server/stream-scope.ts";
import { configureSttKeyMissing } from "@orbitutor/server/server/stt-key.ts";
import { configureDrainRefusal, configureTurnHooks } from "@orbitutor/server/server/turn-hooks.ts";
import { configureUploadIntake } from "@orbitutor/server/server/upload-intake.ts";
import { hostedStoreScope } from "./active-stores.ts";
import { hostedCapabilityGate } from "./capabilities.ts";
import { hostedDemoBrowser } from "./demo-checks.ts";
import { hostedFileAccessPolicy } from "./file-access.ts";
import { hostedOwnershipGates } from "./foreign-ids.ts";
import { e2eModelCatalogOrigin } from "./model-catalog-origin.ts";
import { hostedModelFetchPolicy } from "./model-fetch.ts";
import { hostedModelsSourceHook } from "./models.ts";
import { hostedPluginScope } from "./plugin-scope.ts";
import { hostedCsrfRefusal } from "./request-guards.ts";
import { drainRefusal } from "./shutdown.ts";
import { hostedStreamScope } from "./sse.ts";
import { savedSttKeyMissing } from "./stt-key.ts";
import { hostedRegistryScope } from "./tenant.ts";
import { hostedTurnHooks } from "./turn-durability.ts";
import { hostedUploadIntake } from "./uploads.ts";

/** Install every hook of the web app (idempotent). */
export function installHostedHooks(): void {
	// 1 stores, and the ownership gates for ids routes receive.
	configureStoreScope(hostedStoreScope);
	configureOwnershipGates(hostedOwnershipGates);
	// 2 keys and models: keys are per user, never in process.env; one Models
	// collection per user; custom endpoints through the SSRF-safe fetch; the
	// dictation route's reply when the user saved no Deepgram key.
	configureKeySource({ processEnv: () => false });
	configureModelsSource(hostedModelsSourceHook);
	configureModelFetch(hostedModelFetchPolicy);
	configureSttKeyMissing(savedSttKeyMissing);
	// The model catalog refresh: pi.dev, or in e2e test mode only the
	// stack's fake pi.dev (undefined, the default, everywhere else).
	configureModelCatalogOrigin(e2eModelCatalogOrigin());
	// 3 per-user registries.
	configureRegistryScope(hostedRegistryScope);
	// 4 events scoped by user; SSE pings, drain and reconnect.
	configureStreamScope(hostedStreamScope);
	// 5 turns: uploads materialized before a turn, the confirmed flush, the
	// drain's refusal of new work, notes imports by upload id.
	configureTurnHooks(hostedTurnHooks);
	configureDrainRefusal(drainRefusal);
	configureUploadIntake(hostedUploadIntake);
	// 6 file access: the user's scratch dir is the only root.
	configureFileAccessPolicy(hostedFileAccessPolicy);
	configureFileScopeRequired(() => true);
	// 7 per-user plugin runtimes.
	configurePluginScope(hostedPluginScope);
	// 8 capabilities, the API request policy (CSRF) and the demo browser.
	configureCapabilityGate(hostedCapabilityGate);
	configureApiRequestPolicy(hostedCsrfRefusal);
	configureDemoBrowser(hostedDemoBrowser);
}
