/**
 * The colors of a theme on the phone. The themes are the desktop's (fork
 * src/core/themes.ts). Each text passes WCAG AA: a theme color that is too
 * faint gets stronger (D-027, tests/palette.test.ts).
 */
import { DEFAULT_THEME_ID, resolveTheme, themeVars } from "./shared";

export interface Palette {
	/** The page. */
	bg: string;
	/** Cards, the composer, the user band (`--card`). */
	panel: string;
	/** Borders (`--border`). */
	line: string;
	/** Strong lines: plan graph boxes and arrows (`--lh-line-strong`). */
	lineStrong: string;
	text: string;
	muted: string;
	/** A selected option, a pressed row (`--accent`, the hover surface). */
	hover: string;
	/** Filled buttons and the selected border (`--primary`). */
	primary: string;
	onPrimary: string;
	/** Links and list markers (`--lh-accent`). */
	accent: string;
	/** Bold, italic and inline code text (`--lh-ink-strong`, `-italic`, `-code`). */
	strong: string;
	italic: string;
	code: string;
	/** Code block and inline code background: the page mixed with black in
	 *  oklab, 86% (dark) or 96% (light), as the desktop `color-mix`. */
	codeBg: string;
	danger: string;
	ok: string;
	warning: string;
}

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (rgb: number[]) =>
	`#${rgb.map((x) => Math.round(x).toString(16).padStart(2, "0")).join("")}`;
const toLinear = (x: number) =>
	x / 255 <= 0.04045 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4;
const fromLinear = (x: number) =>
	255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055);

/** The WCAG contrast of two colors. */
export function contrast(a: string, b: string): number {
	const [high, low] = [a, b]
		.map((hex) => {
			const [r, g, blue] = channels(hex).map(toLinear);
			return 0.2126 * r! + 0.7152 * g! + 0.0722 * blue!;
		})
		.sort((x, y) => y - x);
	return (high! + 0.05) / (low! + 0.05);
}

/** The color, mixed with the text color until it is readable on each page color. */
function readable(color: string, text: string, pages: string[], least = 4.5): string {
	const [from, to] = [channels(color), channels(text)];
	for (let part = 0; part < 1; part += 0.05) {
		const mixed = toHex(from.map((x, i) => x + (to[i]! - x) * part));
		if (pages.every((page) => contrast(mixed, page) >= least)) return mixed;
	}
	return text;
}

const made = new Map<string, Palette>();

/** The palette of a desktop theme. The same theme always gives the same object. */
export function paletteOf(id: string): Palette {
	const known = made.get(id);
	if (known) return known;
	const { colors, mode, buttons } = resolveTheme(id);
	const { background: bg, surface: panel, text } = colors;
	const vars = themeVars(colors, mode, buttons);
	// In oklab, a mix with black makes the linear color darker by the cube.
	const shade = (mode === "dark" ? 0.86 : 0.96) ** 3;
	const codeBg = toHex(channels(bg).map((x) => fromLinear(toLinear(x) * shade)));
	const palette: Palette = {
		bg,
		panel,
		line: colors.border,
		lineStrong: text,
		text,
		muted: readable(colors.textMuted, text, [bg, panel]),
		hover: vars["--accent"]!,
		primary: vars["--primary"]!,
		onPrimary: vars["--primary-foreground"]!,
		accent: readable(colors.accent, text, [bg]),
		strong: readable(colors.bold, text, [bg]),
		italic: readable(colors.italic, text, [bg]),
		code: readable(colors.code, text, [codeBg]),
		codeBg,
		danger: readable(colors.error, text, [bg]),
		ok: readable(colors.success, text, [bg], 3),
		warning: readable(colors.warning, text, [bg], 3),
	};
	made.set(id, palette);
	return palette;
}

/** The themes of "Same as iPhone". */
export const PALETTES: Readonly<Record<"dark" | "light", Palette>> = {
	dark: paletteOf(DEFAULT_THEME_ID),
	light: paletteOf("orbitutor-light"),
};
