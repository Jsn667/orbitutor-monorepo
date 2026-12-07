/**
 * The store switch behind src/server/stores.ts. `stores` is a set of
 * delegating objects: every method call resolves `activeStores()` first, so a
 * reference captured at import time (plugins.ts, route modules) always reaches
 * the right adapter.
 *
 *  - Desktop (ORBITUTOR_HOSTED unset): the fs singletons in src/store/, exactly
 *    as before.
 *  - Hosted: the current user's in-memory stores
 *    (`getLoadedUserData(requireUser().userId).stores`). With no user context,
 *    or a user whose data is not loaded, every call throws (fail closed).
 *
 * stores.ts re-exports all of this. This module has no import side effects
 * and imports only adapters and hosted/*, so store-backed modules that
 * stores.ts did not reach before (keys.ts, custom-provider*.ts, plugin-host.ts,
 * …) import it directly: no import cycle, no new boot side effects.
 */
import { chatStore } from "@orbitutor/server/store/chats.ts";
import { graphStore } from "@orbitutor/server/store/graph.ts";
import { sourceOrganizationStore } from "@orbitutor/server/store/source-organization.ts";
import { jobStore } from "@orbitutor/server/store/jobs.ts";
import { readFileAccessSettings, settingsStore } from "@orbitutor/server/store/settings.ts";
import { themeStore } from "@orbitutor/server/store/themes.ts";
import { authStore, readCustomAuth, writeCustomAuth } from "@orbitutor/server/store/auth.ts";
import { promptOverrides } from "@orbitutor/server/store/prompt-overrides.ts";
import { readRenderSettings, writeRenderSettings } from "@orbitutor/server/store/render-settings.ts";
import { assertGraphFormat, readGraphFormat } from "@orbitutor/server/store/graph-format.ts";
import { createPluginAgentRecordStore } from "@orbitutor/server/store/plugin-agent-records.ts";
import { createPluginTaskRecordStore, readPluginTaskRecord, recoverPluginTaskRecords } from "@orbitutor/server/store/plugin-task-records.ts";
import type {
	AuthStore,
	ChatStore,
	GraphStore,
	JobStore,
	PromptOverrideStore,
	SettingsStore,
	SourceOrganizationStore,
	ThemeStore,
} from "@orbitutor/core/ports";
import { isHosted } from "./mode.ts";
import { requireUser } from "./user-context.ts";
import { getLoadedUserData } from "./user-data.ts";

// Adapter helpers that hold no user data: a path check, and the atomic file
// write the machine-wide model-catalog cache uses.
export { safePluginDataDirectory } from "@orbitutor/server/store/plugin-data-paths.ts";
export { writeFileAtomicSync } from "@orbitutor/server/store/atomic-write.ts";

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

/** The desktop's fs adapters (the composition before hosted mode). */
export const desktopStores: Stores = {
	chatStore,
	graphStore,
	sourceOrganizationStore,
	jobStore,
	settingsStore,
	themeStore,
	authStore,
	promptOverrideStore: promptOverrides,
	customAuthStore: { readCustomAuth, writeCustomAuth },
	fileAccessSettingsStore: { readFileAccessSettings },
	renderSettingsStore: { readRenderSettings, writeRenderSettings },
	graphFormatStore: { assertGraphFormat, readGraphFormat },
	pluginRecordStores: { createPluginAgentRecordStore, createPluginTaskRecordStore, readPluginTaskRecord, recoverPluginTaskRecords },
};

/** The stores for this call: the fs adapters on desktop, the current user's
 * when hosted. Throws when hosted and there is no loaded user. */
export function activeStores(): Stores {
	if (!isHosted()) return desktopStores;
	return getLoadedUserData(requireUser().userId).stores;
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
	customAuthStore: delegate("customAuthStore"),
	fileAccessSettingsStore: delegate("fileAccessSettingsStore"),
	renderSettingsStore: delegate("renderSettingsStore"),
	graphFormatStore: delegate("graphFormatStore"),
	pluginRecordStores: delegate("pluginRecordStores"),
};
