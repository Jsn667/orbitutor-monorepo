/**
 * Issue 22 (palette "Grove") and 12 E4: every text pair of each theme passes WCAG
 * AA (4.5:1). The status inks and the hover surface pass 3:1 (large text
 * and UI parts).
 */
import { contrast, PALETTES, paletteOf, type Palette } from "@/lib/palette";
import { BUILTIN_THEMES } from "@/lib/shared";

const TEXT_PAIRS: [keyof Palette, keyof Palette][] = [
	["text", "bg"],
	["text", "panel"],
	["muted", "bg"],
	["muted", "panel"],
	["onPrimary", "primary"],
	["accent", "bg"],
	["strong", "bg"],
	["italic", "bg"],
	["code", "codeBg"],
	["danger", "bg"],
];
const UI_PAIRS: [keyof Palette, keyof Palette][] = [
	["ok", "bg"],
	["warning", "bg"],
	["primary", "bg"],
];

describe.each(BUILTIN_THEMES.map((t) => [t.name, t.id]))("the theme %s", (_name, id) => {
	const p = paletteOf(id);

	it.each(TEXT_PAIRS)("%s on %s passes 4.5:1", (fg, bg) => {
		expect(contrast(p[fg], p[bg])).toBeGreaterThanOrEqual(4.5);
	});

	it.each(UI_PAIRS)("%s on %s passes 3:1", (fg, bg) => {
		expect(contrast(p[fg], p[bg])).toBeGreaterThanOrEqual(3);
	});
});

it("a theme color that is readable does not change", () => {
	const { colors } = BUILTIN_THEMES.find((t) => t.id === "catppuccin-mocha")!;
	expect(paletteOf("catppuccin-mocha")).toMatchObject({
		muted: colors.textMuted,
		accent: colors.accent,
		code: colors.code,
		danger: colors.error,
	});
	// The desktop's color-mix and hover surface.
	expect(PALETTES.dark).toMatchObject({ codeBg: "#0e0e0e", hover: "#2a2a2a", muted: "#9a9a9a" });
	expect(PALETTES.light).toMatchObject({ codeBg: "#edece8", hover: "#e2e0d8", muted: "#67665f" });
});
