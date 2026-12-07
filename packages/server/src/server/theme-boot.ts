/**
 * THE FIRST-PAINT THEME (theme wave, 2026-11-04): what app/layout.tsx puts
 * on <html> before any client code runs — the record's appearance, the
 * active theme (a preset or an imported file; Default when the id is gone)
 * and its color variables with every override applied. Read the record
 * and only the selected custom file (the layout calls connection()
 * first, so this never bakes into a prerender).
 */

import { effectiveColors, isBuiltinThemeId, resolveTheme, themeVars, type AppearanceSettings, type Theme } from "@orbitutor/core";
import { stores } from "../../../../apps/desktop/src/server/hosted/active-stores.ts";

/** Everything the layout needs for a flash-free first paint. */
export interface ThemeBoot {
	appearance: AppearanceSettings | undefined;
	theme: Theme;
	/** The CSS variables for <html style>. */
	vars: Record<string, string>;
}

/** Read the record and selected custom file; resolve the active theme and its vars. */
export function readThemeBoot(): ThemeBoot {
	const appearance = stores.settingsStore.readSettings()?.appearance;
	const id = appearance?.theme;
	const custom = id && !isBuiltinThemeId(id) ? stores.themeStore.readTheme(id) : null;
	return themeBootOf(appearance, custom);
}

/** The factory theme with no stored appearance: hosted pages rendered without
 * a signed-in user (/sign-in) read no store. */
export function defaultThemeBoot(): ThemeBoot {
	return themeBootOf(undefined, null);
}

function themeBootOf(appearance: AppearanceSettings | undefined, custom: Theme | null): ThemeBoot {
	const theme = resolveTheme(appearance?.theme, custom ? [custom] : []);
	return { appearance, theme, vars: themeVars(effectiveColors(theme, appearance), theme.mode, theme.buttons) };
}
