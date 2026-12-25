import {
	clampThinkingLevel,
	createModels,
	getSupportedThinkingLevels,
	type Api,
	type CacheRetention,
	type Model,
	type Models,
	type MutableModels,
	type Provider,
	type StreamFunction,
} from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { lazyApi, lazyStream } from "@earendil-works/pi-ai/api/lazy";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { type ModelRole } from "#server/config.ts";
import { CLAUDE_CODE_PROVIDER } from "@orbitutor/core/contracts/claude-code";
import { CUSTOM_MODEL_GONE } from "@orbitutor/core/provider-error-text";
import { DEFAULT_THINKING_ORDER } from "@orbitutor/core/settings";
import { appInfo, type AppInfo } from "#server/app-info.ts";
import type { SubscriptionDispatchLifecycle as ChatGPTDispatchLifecycle } from "./subscription-request-cycle.ts";
import { withSavedErrors } from "./saved-provider-errors.ts";
import { providerExtensions } from "./provider-extensions.ts";
import { isSubscriptionProvider, subscriptionModel, subscriptionStream } from "./subscription-providers.ts";
import { hook } from "#server/lib/hook.ts"

/** App identity is immutable and shared by Models and every native Agent.
 * Agent's default Pi attribution otherwise overrides the Models identity.
 * Built from the app's configured info (configureAppInfo), once per value. */
let identity: { info: Readonly<AppInfo>; value: Readonly<{ userAgent: Readonly<{ custom: string }>; attribution: Readonly<{ name: string; url: string }> }> } | undefined;
export function appIdentity() {
	const info = appInfo();
	if (identity?.info !== info) {
		identity = { info, value: Object.freeze({
			userAgent: Object.freeze({ custom: `orbitutor/${info.version}` }),
			attribution: Object.freeze({ name: "orbitutor", url: info.homepage }),
		}) };
	}
	return identity.value;
}

/** The identity of the process-wide collection, read per request: the
 *  collection can be built while a module loads (stores.ts syncs the custom
 *  endpoint on import), before the app configured its info — for example
 *  when Next collects page data at build time without instrumentation. */
const collectionIdentity = Object.freeze({
	get userAgent() { return appIdentity().userAgent; },
	get attribution() { return appIdentity().attribution; },
});

/**
 * The one engine factory every agent's model comes from (the pi-ai swap,
 * docs/archive/pi-engine-swap.md). BYOK ALL THE WAY DOWN (owner, 2026-09-22):
 * there are no factory pins — every engine resolves from a RESOLVED SPEC
 * (the settings chain's output) and the one builder here wires it to
 * pi-ai's federated catalogs.
 *
 * An "engine" is the model + the stream function the agent loop runs on —
 * the two things a test fake replaces. Production engines resolve the model
 * from pi-ai's static catalogs and stream through the same Models
 * collection.
 */

export interface PiEngine {
	model: Model<Api>;
	streamFn: StreamFunction;
	/** The initially resolved (config-or-settings, CLAMPED) thinking level.
	 *  Custom streams re-resolve the original preference per operation. */
	level?: ThinkingLevel;
}

export type { ThinkingLevel };

// Route handlers can have separate module instances in Next.js. All of
// their collections see the same validated overlay without changing auth.
const CATALOG_KEY = Symbol.for("lh.model-catalog-overlay");
const catalogGlobal = globalThis as typeof globalThis & { [CATALOG_KEY]?: ReadonlyMap<string, readonly Model<Api>[]> };

export function setModelCatalogOverlay(models: ReadonlyMap<string, readonly Model<Api>[]>): void {
	catalogGlobal[CATALOG_KEY] = models;
}

function withCatalogOverlay(provider: Provider): Provider {
	return {
		...provider,
		getModels: () => {
			const extra = catalogGlobal[CATALOG_KEY]?.get(provider.id);
			return extra?.length ? [...provider.getModels(), ...extra] : provider.getModels();
		},
		getAllModels: () => {
			const base = provider.getAllModels?.() ?? provider.getModels();
			const extra = catalogGlobal[CATALOG_KEY]?.get(provider.id);
			return extra?.length ? [...base, ...extra] : base;
		},
	};
}

let collection: ReturnType<typeof createModels> | undefined;
interface ProviderSource {
	sync(models: MutableModels): void;
	isCustom(id: string): boolean;
}
let providerSource: ProviderSource | undefined;

/** Configuration IO is injected by the server; the agent never imports stores. */
export function configureProviderSource(source: ProviderSource): void {
	// Server module re-evaluation can replace the source while this collection
	// survives. Retire only the previous source's routes, not built-ins.
	if (providerSource) {
		const held = new Set<MutableModels>([...(desktopModelsSource.collections?.() ?? []), ...(modelsSource.get().collections?.() ?? [])]);
		for (const models of held) {
			for (const provider of models.getProviders()) {
				if (providerSource.isCustom(provider.id)) models.deleteProvider(provider.id);
			}
		}
	}
	providerSource = source;
}

/** What a models source receives from this module per call: this module
 * instance's custom-provider sync and catalog overlay (Next compiles route
 * modules separately, so a source installed at boot must not close over its
 * own copy of this module). */
export interface ModelsTools {
	/** Apply the configured custom endpoint to `models` (may read the stores). */
	syncProviders(models: MutableModels): void;
	/** A provider whose catalog includes the remote catalog overlay. */
	withCatalogOverlay(provider: Provider): Provider;
}

/** Where `piModels()` and the OpenRouter key come from (HOOKS.md, group 2).
 * Default: the one process-wide collection with every builtin provider,
 * authenticated by pi-ai from the environment. An app with per-user keys
 * installs its own (for example one collection per user). */
export interface ModelsSource {
	/** The Models collection for this call. */
	models(tools: ModelsTools): MutableModels;
	/** The OpenRouter API key for this call (BYOK). */
	openRouterApiKey(): string | undefined;
	/** Every collection the source currently holds, so a replaced custom
	 *  provider source can retire its routes from them. */
	collections?(): Iterable<MutableModels>;
}

/** The process-wide pi-ai Models collection — EVERY builtin provider's
 *  catalog (model slots wave, 2026-09-20): engines and the picker resolve
 *  against all of pi-ai's per-provider catalogs, so a settings slot can pin
 *  any native model id. Auth is resolved per request by pi-ai itself from
 *  the environment (the keys seam reflects file-saved keys into env), and
 *  a provider with no key simply fails its stream with "not configured" —
 *  honest, late, and unreachable through the picker, which gates on
 *  keyPresent. */
export const desktopModelsSource: ModelsSource = {
	models(tools) {
		if (!collection) {
			collection = createModels({ identity: collectionIdentity });
			for (const provider of builtinProviders()) {
				// Keep the native Bedrock implementation reachable by standalone tracing.
				// Pi's default Node-only loader hides this import from bundlers. Only
				// replace its lazy forwarding; preserve the native factory's auth/catalog.
				collection.setProvider(tools.withCatalogOverlay(provider.id === "amazon-bedrock"
					? { ...provider, ...lazyApi(() => import("@earendil-works/pi-ai/api/bedrock-converse-stream")) }
					: provider));
			}
			// App-registered providers (the desktop: the Claude Code CLI).
			for (const extension of providerExtensions()) collection.setProvider(extension.provider);
		}
		tools.syncProviders(collection);
		return collection;
	},
	/** Tests never read this — they inject engines. */
	openRouterApiKey: () => process.env.OPENROUTER_API_KEY || undefined,
	collections: () => (collection ? [collection] : []),
};

const modelsSource = hook<ModelsSource>("models-source", desktopModelsSource);

/** Install (or with `undefined` remove) the app's models source. */
export function configureModelsSource(source: ModelsSource | undefined): void {
	modelsSource.set(source);
}

const tools: ModelsTools = {
	syncProviders: (models) => providerSource?.sync(models),
	withCatalogOverlay,
};

/** The Models collection for this call (see ModelsSource). */
export function piModels(): MutableModels {
	return modelsSource.get().models(tools);
}

/** OpenRouter API key (BYOK); tests never read this — they inject engines. */
export function openRouterApiKey(): string | undefined {
	return modelsSource.get().openRouterApiKey();
}

/** A fully-resolved model pin — the shape every engine now comes from:
 *  the settings-resolution chain's output (role override → slot, or the
 *  chat's conversation chain). thinkingLevel is OPTIONAL: unset means
 *  the baked default resolves here (owner 2026-09-22) — the first entry
 *  of DEFAULT_THINKING_ORDER the model supports. */
export interface ResolvedModelSpec {
	provider: string;
	id: string;
	thinkingLevel?: ThinkingLevel;
}

/** The first entry of the baked default order the model supports (owner,
 *  2026-09-22). A non-reasoning model reports exactly ["off"], so the
 *  order walk lands there naturally. */
function defaultThinkingLevel(model: Model<Api>): ThinkingLevel {
	const supported = getSupportedThinkingLevels(model);
	for (const level of DEFAULT_THINKING_ORDER) {
		if (supported.includes(level)) return level;
	}
	return supported[0] ?? "off";
}

/** The production engine for a RESOLVED spec (model slots wave,
 *  2026-09-20): provider-aware catalog lookup + thinking clamp. The API
 *  key is resolved by pi-ai itself from the environment per request (the
 *  keys seam reflects file-saved keys into env), so the engine never
 *  hardcodes OpenRouter's. */
export function piEngineForSpec(spec: ResolvedModelSpec, background: boolean | (() => boolean) = true, lifecycle?: ChatGPTDispatchLifecycle, cacheRetention?: () => CacheRetention | undefined): PiEngine {
	const models: Models = piModels();
	// Subscription logins (ChatGPT plan, native subscriptions): the app's connections.
	const subscription = isSubscriptionProvider(spec.provider);
	const registeredModel = subscription ? subscriptionModel(spec.provider, spec.id) : models.getModel(spec.provider, spec.id);
	const custom = providerSource?.isCustom(spec.provider) ?? false;
	// Custom endpoint owners authorize image attempts independently of sparse
	// discovery metadata. Never promote the registered/catalog capabilities.
	const permitImages = (value: Model<Api>): Model<Api> => ({ ...value, input: ["text", "image"] });
	const model = custom && registeredModel ? permitImages(registeredModel) : registeredModel;
	if (!model) {
		throw new Error(`${spec.provider} catalog has no model ${spec.id}`);
	}
	// UNSET level → the baked default order (first entry the model
	// supports); SET level → pi's native nearest-clamp (model swaps keep
	// the user's intent and adapt honestly).
	const thinkingPreference = spec.thinkingLevel;
	const level = thinkingPreference
		? clampThinkingLevel(model, thinkingPreference)
		: defaultThinkingLevel(model);
	// A lesson's agent loop can stay alive through many tool calls. Remember
	// only that this is a custom route, never its configuration for that run.
	return {
		model,
		level,
		// The agent loop forwards state.thinkingLevel as `reasoning` (undefined
		// = off on pi-ai's scale). Built-ins keep the factory clamp; custom
		// requests re-resolve thinking against their current metadata below.
		streamFn: withSavedErrors((requestModel, context, options) => {
			// Read the slot preference for every operation, not just engine creation.
			// Unset adds NOTHING: native defaults/env and explicit caller options survive.
			const retention = cacheRetention?.();
			const requestOptions = {
				...options,
				...(retention !== undefined ? { cacheRetention: retention } : {}),
				reasoning: level === "off" ? undefined : level,
			};
			if (custom) {
				// Revalidate before EVERY upstream model operation, including later
				// tool-loop steps. Resolve thinking from the ORIGINAL preference (or
				// existing default order), not a previous metadata snapshot's clamp.
				// Pi retains the setup of an operation already in flight.
				const current = piModels();
				const currentModel = current.getModel(spec.provider, spec.id);
				if (!currentModel) return lazyStream(requestModel, async () => { throw new Error(CUSTOM_MODEL_GONE); });
				const currentLevel = thinkingPreference
					? clampThinkingLevel(currentModel, thinkingPreference)
					: defaultThinkingLevel(currentModel);
				return current.streamSimple(permitImages(currentModel), context, { ...requestOptions, reasoning: currentLevel === "off" ? undefined : currentLevel });
			}
			const purpose = typeof background === "function" ? background : () => background;
			const stream = subscription ? subscriptionStream(spec.provider, models, purpose, lifecycle) : models.streamSimple.bind(models);
			// Direct Anthropic auth is resolved per request. Keep full replay: Pi's
			// message-thread fingerprint does not include that rotating credential.
			const wireModel = requestModel.provider === "anthropic" && requestModel.api === "anthropic-messages"
				? { ...requestModel, compat: { ...requestModel.compat, supportsMessageThreads: false } }
				: requestModel;
			return stream(wireModel, context, requestOptions);
		}, subscription || spec.provider === CLAUDE_CODE_PROVIDER),
	};
}

/** The LEGACY role entry point — BYOK made it an honest THROWER (owner,
 *  2026-09-22): no factory pins exist to fall back to, and this module
 *  cannot read settings (architecture law — the agent layer never
 *  imports the server layer). Production resolves the chain in
 *  chat-handler and ALWAYS injects engines; reaching this means a
 *  wiring bug, so it fails loudly instead of guessing a model. */
export function piEngineFor(role: ModelRole): PiEngine {
	throw new Error(
		`no configured model for role "${role}" — set your model slots (settings → models)`,
	);
}
