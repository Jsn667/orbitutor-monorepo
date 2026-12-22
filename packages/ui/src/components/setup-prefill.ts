/**
 * The setup flow's pure prefill rules (moved out of setup-dialog.tsx for
 * slice L7). A saved pin always wins. With `recommend` (the onboarding
 * wizard's model slots page), a slot with no pin opens with the recommended
 * model of the first connected provider that has a full recommendation
 * (@orbitutor/core firstRecommendedSlots). The learner still saves the
 * models: a prefill writes nothing.
 */

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { firstRecommendedSlots, type ModelCatalogEntry, type ModelSlotName } from "@orbitutor/core";
import { populateLevel } from "#ui/components/thinking-default.ts";

export const SLOT_ORDER: readonly ModelSlotName[] = ["strong", "cheap", "vision"];

/** The GET /api/models response fields the flow consumes. */
export interface ModelsBody {
	models: ModelCatalogEntry[];
	providers: { id: string; keyPresent: boolean }[];
	/** The three tiers' RESOLVED pins (BYOK: NULL per unset tier) — the
	 *  PREFILL + "needed" marks (owner, 2026-09-22): pinned tiers open
	 *  with their pick, unpinned tiers carry the mark. */
	slots?: Record<ModelSlotName, { model: { provider: string; id: string }; thinkingLevel?: ThinkingLevel } | null>;
}

/** Pure: which stage the flow opens at — no keyed provider = keys first
 *  (owner's dependency ordering). Exported for tests. */
export function setupStage(
	providers: { id: string; keyPresent: boolean }[] | null,
): "loading" | "keys" | "pickers" {
	if (providers === null) return "loading";
	return providers.some((p) => p.keyPresent) ? "pickers" : "keys";
}

type ModelSelection = Pick<ModelCatalogEntry, "provider" | "id">;

/** Saved identity is independent of selectable metadata. A disconnected
 * pin still prefills; only the menu is restricted to the live catalog. */
export function prefillFromSlots(
	models: ModelCatalogEntry[],
	slots: Record<ModelSlotName, { model: { provider: string; id: string } } | null> | undefined,
	recommend = false,
): Partial<Record<ModelSlotName, ModelSelection>> {
	const pre: Partial<Record<ModelSlotName, ModelSelection>> = {};
	const recommended = recommend ? firstRecommendedSlots(models) : undefined;
	for (const slot of SLOT_ORDER) {
		const pin = slots?.[slot];
		const entry = pin?.model
			? models.find((m) => m.provider === pin.model!.provider && m.id === pin.model!.id)
			: undefined;
		if (pin?.model) pre[slot] = entry ?? pin.model;
		else if (recommended) pre[slot] = recommended[slot];
	}
	return pre;
}

/** Level prefill (chunk 2): a pinned tier opens with its STORED level
 *  as-is (Save clamps server-side if the ladder lapsed), else the
 *  ordering's level for that model — the level a fresh pick would
 *  populate (owner: the ordering's only purpose is first assignment).
 *  Exported pure for tests. */
export function prefillLevelFromPin(
	entry: ModelCatalogEntry,
	pin: { thinkingLevel?: ThinkingLevel } | null | undefined,
): ThinkingLevel {
	return populateLevel(pin?.thinkingLevel, entry.supportedLevels);
}

/** The levels for the prefilled models: a recommended model gets the level a
 *  fresh pick would get. */
export function prefillLevels(body: ModelsBody | undefined, recommend = false): Partial<Record<ModelSlotName, ThinkingLevel>> {
	const levels: Partial<Record<ModelSlotName, ThinkingLevel>> = {};
	const recommended = recommend && body ? firstRecommendedSlots(body.models) : undefined;
	for (const slot of SLOT_ORDER) {
		const pin = body?.slots?.[slot];
		const entry = pin
			? body?.models.find((m) => m.provider === pin.model.provider && m.id === pin.model.id)
			: recommended?.[slot];
		if (pin?.thinkingLevel !== undefined) levels[slot] = pin.thinkingLevel;
		else if (entry) levels[slot] = prefillLevelFromPin(entry, pin);
	}
	return levels;
}
