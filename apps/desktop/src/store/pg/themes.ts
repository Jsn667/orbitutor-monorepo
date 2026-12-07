/**
 * Custom themes on Postgres: `themes(user_id, id, json)`, with the rules of
 * the fs adapter (src/store/themes.ts): ids follow the slug grammar and never
 * name a built-in theme, a stored theme is re-validated on read (an invalid
 * one is skipped, never thrown), and the list is sorted by id.
 */
import type { ThemeStore } from "@orbitutor/core/ports";
import { isBuiltinThemeId, isThemeId, sanitizeThemeFile, type Theme, type ThemeFile } from "@orbitutor/core/themes";
import type { Stores } from "../../server/hosted/active-stores.ts";
import type { PgAdapterModule } from "./types.ts";

export interface ThemesSnapshot {
	/** Theme id → the stored theme file as JSON text. */
	themes: Map<string, string>;
}

export type ThemeStores = Pick<Stores, "themeStore">;

export const pgThemesModule: PgAdapterModule<ThemeStores, ThemesSnapshot> = {
	async load(client, userId) {
		const { rows } = await client.query<{ id: string; json: string }>("SELECT id, json::text AS json FROM themes WHERE user_id = $1", [userId]);
		return { themes: new Map(rows.map((row) => [row.id, row.json])) };
	},

	create(snapshot, ctx) {
		const themes = new Map(snapshot.themes);

		function read(id: string): Theme | null {
			if (!isThemeId(id) || isBuiltinThemeId(id)) return null;
			const json = themes.get(id);
			if (json === undefined) return null;
			try {
				const theme = sanitizeThemeFile(JSON.parse(json));
				return theme ? { ...theme, id, builtin: false } : null;
			} catch {
				return null;
			}
		}

		const themeStore: ThemeStore = {
			listThemes(): Theme[] {
				return [...themes.keys()]
					.map(read)
					.filter((t): t is Theme => t !== null)
					.sort((a, b) => a.id.localeCompare(b.id));
			},

			readTheme: read,

			writeTheme(id: string, theme: ThemeFile): void {
				if (!isThemeId(id) || isBuiltinThemeId(id)) throw new Error(`Invalid custom theme id "${id}"`);
				const file: ThemeFile = { name: theme.name, mode: theme.mode, colors: theme.colors };
				const json = JSON.stringify(file);
				themes.set(id, json);
				ctx.queue.enqueue(async (client) => {
					await client.query(
						"INSERT INTO themes (user_id, id, json) VALUES ($1, $2, $3::json) ON CONFLICT (user_id, id) DO UPDATE SET json = excluded.json",
						[ctx.userId, id, json],
					);
				});
			},

			deleteTheme(id: string): void {
				if (!isThemeId(id) || isBuiltinThemeId(id)) return;
				if (!themes.delete(id)) return;
				ctx.queue.enqueue(async (client) => {
					await client.query("DELETE FROM themes WHERE user_id = $1 AND id = $2", [ctx.userId, id]);
				});
			},
		};

		return { themeStore };
	},
};
