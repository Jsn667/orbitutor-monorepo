/**
 * Recommended models per provider (WS10, hosted onboarding). After a new web
 * user pastes a provider key, onboarding fills the Strong / Cheap / Vision
 * slots from this table (docs/web-app/PLAN.md "Onboarding": "auto-fill
 * Strong/Cheap/Vision with that provider's recommended models, editable
 * later").
 *
 * This is NOT a factory default (settings.ts, "BYOK all the way down"):
 * nothing resolves through it. Onboarding writes the picks as the user's own
 * explicit slot choices, and only after checking each id against the live
 * model catalog (GET /api/models). A missing id (catalog drift, pi-ai
 * upgrade) means no auto-fill: the user picks the models themselves.
 *
 * PROVISIONAL: the picks are a product decision the owner has not made yet.
 * Every id exists in the installed pi-ai 1.5.2 catalog, and each vision pick
 * accepts image input (tests/recommended-models.test.ts re-checks both
 * against pi-ai). Providers not listed here get no auto-fill.
 *
 * Pure: no node import, no React, no DOM (the phone bundles core with Metro).
 */
import type { ModelCatalogEntry } from "./contracts/models.ts";
import { MODEL_SLOTS, type ModelSlotName } from "./settings.ts";

export type RecommendedModels = Readonly<Record<ModelSlotName, string>>;

/** PROVISIONAL (see the module note): provider id → model id per slot. */
export const RECOMMENDED_MODELS: Readonly<Record<string, RecommendedModels>> = Object.freeze({
	anthropic: { strong: "claude-opus-5-5", cheap: "claude-haiku-5-5", vision: "claude-sonnet-5-5" },
	openai: { strong: "gpt-6.1-sol", cheap: "gpt-6-luna", vision: "gpt-6.1-sol" },
	google: { strong: "gemini-pro-latest", cheap: "gemini-flash-lite-latest", vision: "gemini-flash-latest" },
	openrouter: { strong: "anthropic/claude-sonnet-5.5", cheap: "anthropic/claude-haiku-5.5", vision: "anthropic/claude-sonnet-5.5" },
	xai: { strong: "grok-4.7", cheap: "grok-4.3", vision: "grok-4.7" },
	mistral: { strong: "mistral-large-4", cheap: "mistral-small-latest", vision: "mistral-medium-latest" },
	deepseek: { strong: "deepseek-v4-pro", cheap: "deepseek-flash", vision: "deepseek-flash" },
});

export function recommendedModels(providerId: string): RecommendedModels | undefined {
	return Object.prototype.hasOwnProperty.call(RECOMMENDED_MODELS, providerId) ? RECOMMENDED_MODELS[providerId] : undefined;
}

/**
 * The provider's recommended slots, resolved against a live catalog: every
 * slot's id must be in the catalog for that provider, and the vision pick
 * must accept images. Anything missing returns undefined (no partial fill:
 * the slots are filled together or not at all).
 */
export function resolveRecommendedSlots(
	providerId: string,
	models: readonly ModelCatalogEntry[],
): Record<ModelSlotName, ModelCatalogEntry> | undefined {
	const table = recommendedModels(providerId);
	if (!table) return undefined;
	const out = {} as Record<ModelSlotName, ModelCatalogEntry>;
	for (const slot of MODEL_SLOTS) {
		const entry = models.find((m) => m.provider === providerId && m.id === table[slot]);
		if (!entry) return undefined;
		if (slot === "vision" && !entry.input.includes("image")) return undefined;
		out[slot] = entry;
	}
	return out;
}

/** The recommended slots of the first provider in the catalog whose
 *  recommendation resolves (the catalog lists only connected providers).
 *  The onboarding wizard prefills its model pickers with them (slice L7). */
export function firstRecommendedSlots(
	models: readonly ModelCatalogEntry[],
): Record<ModelSlotName, ModelCatalogEntry> | undefined {
	for (const provider of new Set(models.map((m) => m.provider))) {
		const picks = resolveRecommendedSlots(provider, models);
		if (picks) return picks;
	}
	return undefined;
}
