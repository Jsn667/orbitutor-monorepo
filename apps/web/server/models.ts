/**
 * HOSTED MODE (web app WS4): one Models collection per user, never the
 * process-wide one. Its auth context reads only that user's decrypted keys
 * (`credential`), never process.env, and reports no files, so pi-ai cannot
 * pick up ambient machine credentials. Installed in the server package as
 * its models source (`configureModelsSource`, packages/server/HOOKS.md) by
 * hooks.ts; secrets.ts supplies the key source at boot.
 */
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { createModels, type MutableModels } from "@earendil-works/pi-ai";
import { AUTH_PROVIDER_ENV_VARS, AUTH_PROVIDER_KEYS } from "@orbitutor/core/auth-keys";
import { appIdentity, desktopModelsSource, type ModelsSource, type ModelsTools } from "@orbitutor/server/agent/models.ts";
import { isHosted } from "./mode.ts";

export interface HostedModelsSource {
	/** The current user's id. Throws when there is none (hosted fails closed). */
	requireUserId(): string;
	/** The named provider key of `userId`, or undefined. Throws when `userId`
	 *  is not the current user or is not loaded. */
	credential(userId: string, name: string): string | undefined;
}

interface HostedModelsState {
	source?: HostedModelsSource;
	collections: Map<string, MutableModels>;
}
// Anchored on globalThis: Next compiles route modules separately.
const HOSTED_KEY = Symbol.for("lh.hosted-models");
const hostedGlobal = globalThis as typeof globalThis & { [HOSTED_KEY]?: HostedModelsState };
function hosted(): HostedModelsState {
	return hostedGlobal[HOSTED_KEY] ??= { collections: new Map() };
}

/** Install (or clear) the hosted per-user key source. */
export function configureHostedModels(source: HostedModelsSource | undefined): void {
	hosted().source = source;
}

/** Drop a user's Models collection (eviction, sign-out, account deletion). */
export function evictHostedModels(userId: string): void {
	const state = hosted();
	const models = state.collections.get(userId);
	if (!models) return;
	models.clearProviders();
	state.collections.delete(userId);
}

/** Hosted users get only the builtin providers that take a plain API key the
 *  user can save. Ambient-credential providers (Bedrock, Vertex, Azure,
 *  Cloudflare), subscription logins and the Claude Code CLI are not
 *  registered, so no request can reach machine credentials or local CLIs. */
const HOSTED_PROVIDER_IDS: ReadonlySet<string> = new Set(AUTH_PROVIDER_KEYS.map((p) => p.id));

function hostedSource(): HostedModelsSource {
	const source = hosted().source;
	if (!source) throw new Error("Hosted models are not configured");
	return source;
}

function hostedCollection(userId: string, source: HostedModelsSource, tools: ModelsTools): MutableModels {
	const models = createModels({
		identity: appIdentity(),
		authContext: {
			env: async (name) => (AUTH_PROVIDER_ENV_VARS.has(name) ? source.credential(userId, name) : undefined),
			fileExists: async () => false,
		},
	});
	for (const provider of builtinProviders()) {
		if (HOSTED_PROVIDER_IDS.has(provider.id)) models.setProvider(tools.withCatalogOverlay(provider));
	}
	return models;
}

function hostedModels(tools: ModelsTools): MutableModels {
	const source = hostedSource();
	const userId = source.requireUserId();
	const state = hosted();
	const cached = state.collections.get(userId);
	const models = cached ?? hostedCollection(userId, source, tools);
	tools.syncProviders(models); // reads the user's stores: throws when not loaded
	if (!cached) state.collections.set(userId, models);
	return models;
}

/** The models source hooks.ts installs: per user when hosted, the package
 * default otherwise. */
export const hostedModelsSourceHook: ModelsSource = {
	models: (tools) => (isHosted() ? hostedModels(tools) : desktopModelsSource.models(tools)),
	openRouterApiKey() {
		if (!isHosted()) return desktopModelsSource.openRouterApiKey();
		const source = hostedSource();
		return source.credential(source.requireUserId(), "OPENROUTER_API_KEY") || undefined;
	},
	collections: () => [...(desktopModelsSource.collections?.() ?? []), ...hosted().collections.values()],
};
