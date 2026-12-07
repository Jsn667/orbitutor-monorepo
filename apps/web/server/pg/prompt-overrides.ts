/**
 * Prompt overrides on Postgres: `prompt_overrides(user_id, path, text)`, with
 * the rules of the fs adapter (src/store/prompt-overrides.ts): only valid
 * mirror-layout segment paths are read, written or listed (anything else is
 * null / a no-op), and the list is sorted. Switches stay in the settings
 * record; a stored text alone never enables an override.
 */
import { isValidSegmentPath } from "@orbitutor/core/prompt-segments";
import type { PromptOverrideStore } from "@orbitutor/core/ports";
import type { Stores } from "../../server/hosted/active-stores.ts";
import type { PgAdapterModule } from "./types.ts";

export interface PromptOverridesSnapshot {
	/** Segment path → override text. */
	overrides: Map<string, string>;
}

export type PromptOverrideStores = Pick<Stores, "promptOverrideStore">;

export const pgPromptOverridesModule: PgAdapterModule<PromptOverrideStores, PromptOverridesSnapshot> = {
	async load(client, userId) {
		const { rows } = await client.query<{ path: string; text: string }>("SELECT path, text FROM prompt_overrides WHERE user_id = $1", [userId]);
		return { overrides: new Map(rows.map((row) => [row.path, row.text])) };
	},

	create(snapshot, ctx) {
		const overrides = new Map(snapshot.overrides);

		const promptOverrideStore: PromptOverrideStore = {
			listOverrides(): string[] {
				return [...overrides.keys()].filter(isValidSegmentPath).sort();
			},

			readOverride(segmentPath: string): string | null {
				if (!isValidSegmentPath(segmentPath)) return null;
				return overrides.get(segmentPath) ?? null;
			},

			writeOverride(segmentPath: string, text: string): void {
				if (!isValidSegmentPath(segmentPath)) return;
				overrides.set(segmentPath, text);
				ctx.queue.enqueue(async (client) => {
					await client.query(
						"INSERT INTO prompt_overrides (user_id, path, text) VALUES ($1, $2, $3) ON CONFLICT (user_id, path) DO UPDATE SET text = excluded.text",
						[ctx.userId, segmentPath, text],
					);
				});
			},

			deleteOverride(segmentPath: string): void {
				if (!isValidSegmentPath(segmentPath)) return;
				if (!overrides.delete(segmentPath)) return;
				ctx.queue.enqueue(async (client) => {
					await client.query("DELETE FROM prompt_overrides WHERE user_id = $1 AND path = $2", [ctx.userId, segmentPath]);
				});
			},
		};

		return { promptOverrideStore };
	},
};
