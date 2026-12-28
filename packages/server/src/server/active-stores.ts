/**
 * The store switch behind src/server/stores.ts. `stores` is a set of
 * delegating objects: every method call resolves `activeStores()` first, so a
 * reference captured at import time (plugins.ts, route modules) always reaches
 * the right adapter.
 *
 * Default (the desktop): the fs singletons in src/store/. An app that keeps
 * its users' data elsewhere installs a `StoreScope` at boot
 * (`configureStoreScope`, HOOKS.md); its `current()` may throw (fail closed).
 *
 * stores.ts re-exports all of this. This module has no import side effects
 * and imports only adapters, so store-backed modules that stores.ts did not
 * reach before (keys.ts, custom-provider*.ts, plugin-host.ts, …) import it
 * directly: no import cycle, no new boot side effects.
 */
import { chatStore } from "../store/chats.ts";
import { graphStore } from "../store/graph.ts";
import { sourceOrganizationStore } from "../store/source-organization.ts";
import { jobStore } from "../store/jobs.ts";
import { readFileAccessSettings, settingsStore } from "../store/settings.ts";
import { themeStore } from "../store/themes.ts";
import { authStore, readCustomAuth, writeCustomAuth } from "../store/auth.ts";
import { promptOverrides } from "../store/prompt-overrides.ts";
import { readRenderSettings, writeRenderSettings } from "../store/render-settings.ts";
import { assertGraphFormat, readGraphFormat } from "../store/graph-format.ts";
import { createPluginAgentRecordStore } from "../store/plugin-agent-records.ts";
import { createPluginTaskRecordStore, readPluginTaskRecord, recoverPluginTaskRecords } from "../store/plugin-task-records.ts";
import { practiceReviewStore } from "../store/practice-reviews.ts";
import { syncStore, type SyncStore } from "../store/sync-store.ts";
import type {
	AuthStore,
	ChatStore,
	GraphStore,
	JobStore,
	PracticeReviewStore,
	PromptOverrideStore,
	SettingsStore,
	SourceOrganizationStore,
	ThemeStore,
} from "@orbitutor/core/ports";
import { hook } from "../lib/hook.ts";

// Adapter helpers that hold no user data: a path check, and the atomic file
// write the machine-wide model-catalog cache uses.
export { safePluginDataDirectory } from "../store/plugin-data-paths.ts";
export { writeFileAtomicSync } from "../store/atomic-write.ts";
// The store of an app with no Trash and no sync.
export { noSyncStore } from "../store/sync-store.ts";

/** Every store a user's data is reached through. Satisfies core/graph.ts's
 * GraphDeps structurally. The non-port members group the adapter functions
 * that used to be imported from src/store/ directly. */
export interface Stores {
	chatStore: ChatStore;
	graphStore: GraphStore;
	sourceOrganizationStore: SourceOrganizationStore;
	jobStore: JobStore;
	settingsStore: SettingsStore;
	themeStore: ThemeStore;
	authStore: AuthStore;
	promptOverrideStore: PromptOverrideStore;
	/** The review ledger of spaced practice (ADR 0003). */
	practiceReviewStore: PracticeReviewStore;
	/** The families of the lessons, the Trash and the sync state (ADR 0005). */
	syncStore: SyncStore;
	/** The custom endpoint's binding + key, one atomic record (src/store/auth.ts). */
	customAuthStore: { readCustomAuth: typeof readCustomAuth; writeCustomAuth: typeof writeCustomAuth };
	/** The file-access policy as read from the settings record (src/store/settings.ts). */
	fileAccessSettingsStore: { readFileAccessSettings: typeof readFileAccessSettings };
	/** Graph render settings (src/store/render-settings.ts). */
	renderSettingsStore: { readRenderSettings: typeof readRenderSettings; writeRenderSettings: typeof writeRenderSettings };
	/** The graph-family format stamp: its read guard and the stamp itself (src/store/graph-format.ts). */
	graphFormatStore: { assertGraphFormat: typeof assertGraphFormat; readGraphFormat: typeof readGraphFormat };
	/** Plugin agent/task records (src/store/plugin-*-records.ts). */
	pluginRecordStores: {
		createPluginAgentRecordStore: typeof createPluginAgentRecordStore;
		createPluginTaskRecordStore: typeof createPluginTaskRecordStore;
		readPluginTaskRecord: typeof readPluginTaskRecord;
		recoverPluginTaskRecords: typeof recoverPluginTaskRecords;
	};
}

/** The desktop's fs adapters (the default composition). */
export const desktopStores: Stores = {
	chatStore,
	graphStore,
	sourceOrganizationStore,
	jobStore,
	settingsStore,
	themeStore,
	authStore,
	promptOverrideStore: promptOverrides,
	practiceReviewStore,
	syncStore,
	customAuthStore: { readCustomAuth, writeCustomAuth },
	fileAccessSettingsStore: { readFileAccessSettings },
	renderSettingsStore: { readRenderSettings, writeRenderSettings },
	graphFormatStore: { assertGraphFormat, readGraphFormat },
	pluginRecordStores: { createPluginAgentRecordStore, createPluginTaskRecordStore, readPluginTaskRecord, recoverPluginTaskRecords },
};

/** Where the stores of a call come from (HOOKS.md, group 1). */
export interface StoreScope {
	/** The stores for this call. May throw (no request context: fail closed). */
	current(): Stores;
	/** True when stores exist only inside a request, so the import-time boot
	 *  steps that read stored data (the custom endpoint sync in stores.ts) do
	 *  not run. */
	perRequest(): boolean;
}

/** The default scope: the fs adapters, readable at any time. */
export const desktopStoreScope: StoreScope = { current: () => desktopStores, perRequest: () => false };

const storeScope = hook<StoreScope>("store-scope", desktopStoreScope);

/** Install (or with `undefined` remove) the app's store scope. */
export function configureStoreScope(scope: StoreScope | undefined): void {
	storeScope.set(scope);
}

/** The stores for this call (the installed scope's, else the fs adapters). */
export function activeStores(): Stores {
	return storeScope.get().current();
}

/** Whether stores exist only inside a request (see StoreScope.perRequest). */
export function storesPerRequest(): boolean {
	return storeScope.get().perRequest();
}

type Methods = Record<string, (...args: unknown[]) => unknown>;

function delegate<K extends keyof Stores>(key: K): Stores[K] {
	const methods: Methods = {};
	for (const name of Object.keys(desktopStores[key])) {
		methods[name] = (...args) => (activeStores()[key] as unknown as Methods)[name]!(...args);
	}
	return methods as unknown as Stores[K];
}

/** The delegating stores every server module uses. */
export const stores: Stores = {
	chatStore: delegate("chatStore"),
	graphStore: delegate("graphStore"),
	sourceOrganizationStore: delegate("sourceOrganizationStore"),
	jobStore: delegate("jobStore"),
	settingsStore: delegate("settingsStore"),
	themeStore: delegate("themeStore"),
	authStore: delegate("authStore"),
	promptOverrideStore: delegate("promptOverrideStore"),
	practiceReviewStore: delegate("practiceReviewStore"),
	syncStore: delegate("syncStore"),
	customAuthStore: delegate("customAuthStore"),
	fileAccessSettingsStore: delegate("fileAccessSettingsStore"),
	renderSettingsStore: delegate("renderSettingsStore"),
	graphFormatStore: delegate("graphFormatStore"),
	pluginRecordStores: delegate("pluginRecordStores"),
};
