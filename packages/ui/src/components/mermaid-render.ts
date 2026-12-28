/**
 * The app's ONE mermaid renderer (the chrome-melt wave, 2026-09-19): both the
 * in-chat block (components/md-blocks.tsx) and the session-scoped focus
 * overlay (components/session-overlay.tsx) render charts through this module
 * — one config per rendered mode, one plugin instance, unique render ids. This
 * REPLACES streamdown's internal mermaid path entirely: its fullscreen portal
 * was hard-wired `fixed inset-0` (covering the window-drag bar, X landing in
 * drag territory) with no styling hook, which is what drove the custom
 * component in the first place.
 */

import { createMermaidPlugin } from "@streamdown/mermaid";
import type { MermaidConfig } from "mermaid";
import type { RenderedMode } from "@orbitutor/core";

/** The chart's base font size (px) — mermaid sizes ALL text relative to
 *  this, so it's the number the display-width cap (md-blocks) divides by:
 *  a chart shown at its natural width renders text at exactly this size.
 *  Pinned explicitly so a mermaid default change can't silently shift the
 *  cap (owner rule, chrome-melt tweaks wave, 2026-09-19: chart text must
 *  never render larger than the session's own text). */
export const MERMAID_FONT_SIZE = 16;

// Diagrams follow the rendered mode (light-mode wave, 2026-10-29): mermaid's
// dark theme in dark, its default theme in light. Callers pass the
// provider's resolvedMode and re-render when it changes. (Moved from
// ai-elements/message.tsx when the renderer became app-owned; the old
// `mermaid` prop wiring is retired.)
export function mermaidConfig(mode: RenderedMode): MermaidConfig {
	return {
		fontFamily: "ui-sans-serif, system-ui, sans-serif",
		fontSize: MERMAID_FONT_SIZE,
		securityLevel: "strict",
		theme: mode === "dark" ? "dark" : "default",
		// "strict" lets a label or a directive load a remote resource. The page
		// policy stops that in the browser (docs/adr/0007-page-network-policy.md);
		// this second layer removes the usual ways, so the diagram still shows.
		// `svg` stays: Mermaid's own icons go through the same filter.
		dompurifyConfig: {
			FORBID_TAGS: ["style", "img", "image", "feimage", "input", "picture", "video", "audio"],
			FORBID_ATTR: ["background"],
		},
		// Keys that the diagram itself cannot set (Mermaid adds its own list).
		secure: ["dompurifyConfig", "themeCSS", "fontFamily", "altFontFamily"],
	};
}

// Comments, quoted text and `@{ … }` blocks. As in Mermaid, only a double
// quote hides a brace.
const BLOCKS = /^[ \t]*%%(?!\{).*|"[^"]*"|@\{(?:"[^"]*"|[^"}]+)*/gm;
// In a block: an `img` key that is not `data:`, or a quoted value.
const IMAGE_KEY = /(^@\{|[,\n])([ \t]*(["']?))img(?=\3\s*:(?!\s*["']?data:))|"[^"]*"|:[ \t]*'[^']*'(?:'[^']*')*/g;

/** Mermaid loads the picture of an image node (`A@{ img: "…" }`) while it
 *  draws, before any filter of the SVG. Without the `img` key, the node is a
 *  plain box with its label. A `data:` picture stays. */
export function withoutRemotePictures(chart: string): string {
	return chart.replace(BLOCKS, (part) => part.startsWith("@") ? part.replace(IMAGE_KEY, (all, before, space) => before ? `${before}${space}x` : all) : part);
}

const plugin = createMermaidPlugin();

/** Render one chart source to an svg string. The id is unique per call —
 *  mermaid caches rendered ids, and a repeated id across charts/renders
 *  returns the stale svg (the bug streamdown's own id minting avoids). */
export async function renderMermaid(chart: string, mode: RenderedMode): Promise<string> {
	const id = `lh-mermaid-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
	try {
		return (await plugin.getMermaid(mermaidConfig(mode)).render(id, withoutRemotePictures(chart))).svg;
	} catch (error) {
		// The browser's error for a picture that it blocked or cannot read.
		if (error instanceof DOMException && error.name === "EncodingError") throw new Error("A picture in this diagram cannot be shown.");
		throw error;
	}
}
