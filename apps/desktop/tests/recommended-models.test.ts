/**
 * The recommended-models table (WS10, provisional; packages/core/src/
 * recommended-models.ts) never names a model the installed pi-ai catalog
 * lacks, every vision pick takes images, and every provider in it is a
 * plain-key provider the web app's onboarding can offer.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AUTH_PROVIDER_KEYS, MODEL_SLOTS, type ModelCatalogEntry } from "@orbitutor/core";
import { RECOMMENDED_MODELS, firstRecommendedSlots, recommendedModels, resolveRecommendedSlots } from "@orbitutor/core/recommended-models";
import { getBuiltinModels } from "../../../node_modules/@earendil-works/pi-ai/dist/providers/all.js";

const builtin = (provider: string) => (getBuiltinModels as (p: string) => { id: string; input: string[] }[])(provider);

describe("RECOMMENDED_MODELS", () => {
	for (const [provider, picks] of Object.entries(RECOMMENDED_MODELS)) {
		it(`${provider}: every pick is in pi-ai's catalog; the vision pick takes images`, () => {
			assert.ok(AUTH_PROVIDER_KEYS.some((p) => p.id === provider), `${provider} is a plain-key provider`);
			const models = builtin(provider);
			for (const slot of MODEL_SLOTS) {
				const model = models.find((m) => m.id === picks[slot]);
				assert.ok(model, `${provider}:${picks[slot]} (${slot}) exists in pi-ai`);
				if (slot === "vision") assert.ok(model.input.includes("image"), `${provider}:${picks[slot]} takes images`);
			}
		});
	}

	it("unknown and inherited keys have no recommendation", () => {
		assert.equal(recommendedModels("groq"), undefined);
		assert.equal(recommendedModels("toString"), undefined);
		assert.equal(recommendedModels("__proto__"), undefined);
	});
});

describe("resolveRecommendedSlots", () => {
	const entry = (id: string, input: ("text" | "image")[] = ["text", "image"], provider = "anthropic"): ModelCatalogEntry =>
		({ id, name: id, provider, reasoning: true, input, supportedLevels: [], cost: null, contextWindow: null, maxTokens: null });
	const picks = RECOMMENDED_MODELS.anthropic!;
	const all = [...new Set(Object.values(picks))].map((id) => entry(id));

	it("resolves all three slots from the live catalog", () => {
		const resolved = resolveRecommendedSlots("anthropic", all);
		assert.ok(resolved);
		for (const slot of MODEL_SLOTS) assert.equal(resolved[slot].id, picks[slot]);
	});

	it("a missing id, a text-only vision pick or another provider's row gives no fill", () => {
		assert.equal(resolveRecommendedSlots("anthropic", all.filter((m) => m.id !== picks.cheap)), undefined);
		assert.equal(resolveRecommendedSlots("anthropic", all.map((m) => (m.id === picks.vision ? entry(m.id, ["text"]) : m))), undefined);
		assert.equal(resolveRecommendedSlots("anthropic", all.map((m) => entry(m.id, m.input, "openrouter"))), undefined);
		assert.equal(resolveRecommendedSlots("groq", all), undefined);
	});
});

describe("firstRecommendedSlots (the onboarding wizard's model slots page)", () => {
	const entry = (id: string, provider: string): ModelCatalogEntry =>
		({ id, name: id, provider, reasoning: true, input: ["text", "image"], supportedLevels: [], cost: null, contextWindow: null, maxTokens: null });
	const of = (provider: string) => [...new Set(Object.values(RECOMMENDED_MODELS[provider]!))].map((id) => entry(id, provider));

	it("uses the first connected provider in the catalog that has a full recommendation", () => {
		const models = [entry("some-model", "groq"), ...of("openai"), ...of("anthropic")];
		const picks = firstRecommendedSlots(models);
		assert.equal(picks?.strong.provider, "openai");
		assert.equal(picks?.strong.id, RECOMMENDED_MODELS.openai!.strong);
		assert.equal(picks?.cheap.id, RECOMMENDED_MODELS.openai!.cheap);
		assert.equal(picks?.vision.id, RECOMMENDED_MODELS.openai!.vision);
	});

	it("skips a provider whose recommendation does not resolve", () => {
		const partial = of("openai").filter((m) => m.id !== RECOMMENDED_MODELS.openai!.cheap);
		assert.equal(firstRecommendedSlots([...partial, ...of("anthropic")])?.strong.provider, "anthropic");
	});

	it("gives nothing when no provider has a recommendation", () => {
		assert.equal(firstRecommendedSlots([]), undefined);
		assert.equal(firstRecommendedSlots([entry("x", "groq")]), undefined);
	});
});
