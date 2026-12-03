/**
 * Issue 22 phase B2: the static OrbiTutor website in `website/public/`.
 * The pages load nothing from other hosts, every local link and file
 * exists, demo clips play muted and inline, and every text pair of both
 * color modes passes WCAG AA.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const SITE = join(__dirname, "..", "website", "public");
const PAGES = ["index.html", "404.html"];
const html = readFileSync(join(SITE, "index.html"), "utf8");
const css = readFileSync(join(SITE, "style.css"), "utf8");
const headers = readFileSync(join(SITE, "_headers"), "utf8");

function attributes(page: string, name: string): string[] {
	return [...page.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((m) => m[1]);
}

/** A local URL as a path in the site folder ("/a.svg" and "a.svg" are the same file). */
function localFile(url: string): string {
	return join(SITE, url.replace(/^\//, "").replace(/[?#].*$/, "") || "index.html");
}

function luminance(hex: string): number {
	const c = [1, 3, 5]
		.map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
		.map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
	return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

function contrast(a: string, b: string): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

/** The `--name: #hex` values of one CSS block. */
function colors(block: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const m of block.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6});/gi))
		out[m[1]] = m[2].toLowerCase();
	return out;
}

const light = colors(
	css.slice(css.indexOf(":root {"), css.indexOf("@media (prefers-color-scheme: dark)")),
);
const dark = colors(
	css.slice(css.indexOf("@media (prefers-color-scheme: dark)"), css.indexOf("*,")),
);

/**
 * The desktop downloads: GitHub release files of the fork, named as
 * electron-builder names them (electron-builder.yml, plus the Mac names that
 * the fork's Mac release script sets: docs/fork-releases.md).
 */
const RELEASE =
	"https://github.com/cnovelles/learnharness/releases/download/v(\\d+\\.\\d+\\.\\d+)/";
const RELEASE_FILE = new RegExp(`^${RELEASE}OrbiTutor-\\d+\\.\\d+\\.\\d+-`);
const PLATFORM_FILES: Record<string, (v: string) => string> = {
	"mac-arm64": (v) => `OrbiTutor-${v}-arm64.dmg`,
	"mac-x64": (v) => `OrbiTutor-${v}-x64.dmg`,
	"windows-x64": (v) => `OrbiTutor-${v}-x64-setup.exe`,
	"linux-appimage": (v) => `OrbiTutor-${v}-x86_64.AppImage`,
	"linux-deb": (v) => `OrbiTutor-${v}-amd64.deb`,
};

/** The `data-download` key and the href of each download button. */
function downloads(page: string): [string, string][] {
	return [...page.matchAll(/<a\s[^>]*data-download="([^"]+)"[^>]*href="([^"]+)"/g)].map((m) => [
		m[1],
		m[2],
	]);
}

describe.each(PAGES)("the page %s", (name) => {
	const page = readFileSync(join(SITE, name), "utf8");

	it("has no scripts and a strict content security policy", () => {
		expect(page).not.toMatch(/<script/i);
		expect(page).toMatch(/http-equiv="Content-Security-Policy"[^>]*default-src 'none'/);
	});

	it("loads every image, clip, style and icon from its own folder", () => {
		const loaded = [
			...attributes(page, "src"),
			...attributes(page, "srcset"),
			...attributes(page, "poster"),
		];
		// A canonical link names the page's address; the browser does not load it.
		const links = [...page.matchAll(/<link [^>]*href="([^"]*)"/g)]
			.filter((m) => !m[0].includes('rel="canonical"'))
			.map((m) => m[1]);
		expect(loaded.length + links.length).toBeGreaterThan(0);
		for (const url of [...loaded, ...links]) {
			expect(url).not.toMatch(/^(https?:)?\/\//);
			expect(existsSync(localFile(url))).toBe(true);
		}
	});

	it("plays each demo clip muted and inline, with a poster image", () => {
		for (const m of page.matchAll(/<video\b[^>]*>/g)) {
			for (const attr of ["muted", "playsinline", "poster="]) expect(m[0]).toContain(attr);
		}
	});

	it("links out only over HTTPS, with no store links and no stray downloads", () => {
		const hrefs = [...page.matchAll(/<a\s[^>]*href="([^"]*)"/g)].map((m) => m[1]);
		for (const h of hrefs.filter((h) => !h.startsWith("#") && !h.startsWith("/"))) {
			expect(h).toMatch(/^https:\/\//);
			expect(h).not.toMatch(/apps\.apple\.com|testflight/i);
			// A file download must be an installer of the desktop release (see below).
			if (/\.(dmg|zip|exe|appimage|deb|pkg|msi)$/i.test(h)) expect(h).toMatch(RELEASE_FILE);
		}
	});
});

describe("the home page", () => {
	it("points every page anchor at an element on the page", () => {
		const ids = new Set(attributes(html, "id"));
		const anchors = attributes(html, "href").filter((h) => h.startsWith("#"));
		expect(anchors.length).toBeGreaterThan(0);
		for (const a of anchors) expect(ids.has(a.slice(1))).toBe(true);
	});

	it("keeps the AGPL notice and the LearnHarness credit", () => {
		expect(html).toContain("AGPL-3.0-only");
		expect(html).toContain("https://www.gnu.org/licenses/agpl-3.0.html");
		expect(html).toContain("https://github.com/amosblomqvist/learnharness");
		expect(html).toContain("https://learnharness.ai");
		expect(html).toContain("copyright Amos Blomqvist");
	});

	it("names orbitutor.com as its address", () => {
		expect(html).toContain('<link rel="canonical" href="https://orbitutor.com/" />');
		expect(html).toContain('<meta property="og:url" content="https://orbitutor.com/" />');
	});

	it("links to the author's page with the other projects", () => {
		expect(html).toContain('href="https://www.christiangonzalezlopez.com"');
	});
});

describe("the desktop downloads", () => {
	const links = downloads(html);
	const version = links[0]?.[1].match(new RegExp(`^${RELEASE}`))?.[1] ?? "";

	it("has one button for each platform, Mac Intel included", () => {
		expect(links.map(([key]) => key).sort()).toEqual(Object.keys(PLATFORM_FILES).sort());
	});

	it("points each button at the release file of its platform, all of one version", () => {
		expect(version).toMatch(/^\d+\.\d+\.\d+$/);
		for (const [key, href] of links) {
			const base = `https://github.com/cnovelles/learnharness/releases/download/v${version}/`;
			expect(href).toBe(base + PLATFORM_FILES[key](version));
		}
	});

	it("names each button with its visible text first (WCAG label in name)", () => {
		const buttons = [...html.matchAll(/<a\s[^>]*data-download=[^>]*>([\s\S]*?)<\/a/g)];
		expect(buttons.length).toBe(Object.keys(PLATFORM_FILES).length);
		for (const b of buttons) {
			const label = b[0].match(/aria-label="([^"]+)"/)?.[1] ?? "";
			const visible = b[1].replace(/\s+/g, " ").trim();
			expect(visible.length).toBeGreaterThan(0);
			expect(label.startsWith(visible)).toBe(true);
		}
	});

	it("shows Apple Silicon first and puts the others in the More versions panel", () => {
		const panel = html.match(/<details class="downloads-more">([\s\S]*?)<\/details>/)?.[1] ?? "";
		expect(panel).toContain("<summary>More versions</summary>");
		const inside = downloads(panel).map(([key]) => key);
		expect(inside.sort()).toEqual(["linux-appimage", "linux-deb", "mac-x64", "windows-x64"]);
		expect(links[0][0]).toBe("mac-arm64");
	});

	it("keeps the panel open on wide screens only where the browser supports it", () => {
		// Without ::details-content support, the summary must stay visible,
		// or four downloads are hidden on wide screens.
		const guarded =
			css.match(/@supports selector\(::details-content\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
		expect(guarded).toContain(".downloads-more > summary");
		const outside = css.replace(guarded, "");
		expect(outside).not.toMatch(/\.downloads-more > summary \{\s*display: none/);
	});

	it("shows the same version and links its release notes", () => {
		expect(html).toContain(`<span class="badge" data-release-version>v${version}</span>`);
		expect(html).toContain(
			`href="https://github.com/cnovelles/learnharness/releases/tag/v${version}"`,
		);
	});

	it("tells Mac users how to find their chip and Windows users about SmartScreen", () => {
		expect(html).toContain("About This Mac");
		expect(html).toContain("SmartScreen");
		expect(html).toContain("chmod +x");
	});

	it("is the target of the Download link in the header", () => {
		expect(html).toMatch(/<a href="#download" class="nav-cta">Download<\/a>/);
		expect(html).toContain('id="download"');
	});
});

describe("the response headers", () => {
	it("send the same content security policy as the page, plus frame-ancestors", () => {
		const meta = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/)?.[1];
		const sent = headers.match(/Content-Security-Policy: (.*)/)?.[1];
		expect(meta).toBeDefined();
		expect(sent).toBe(`${meta}; frame-ancestors 'none'`);
	});

	it("isolate the page from other sites", () => {
		for (const line of [
			"Referrer-Policy: no-referrer",
			"X-Content-Type-Options: nosniff",
			"Cross-Origin-Opener-Policy: same-origin",
			"Cross-Origin-Resource-Policy: same-origin",
		])
			expect(headers).toContain(line);
	});
});

/** Every file in the deploy folder, as a path relative to it. */
function publishedFiles(dir = SITE): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		return entry.isDirectory() ? publishedFiles(path) : [relative(SITE, path)];
	});
}

describe("the deploy folder", () => {
	// Cloudflare serves every file in website/public/. Only web files may be
	// there: no dotfiles (.env, .git), no source, config, docs or data files.
	const WEB_FILE = /\.(html|css|svg|ico|png|webp|jpg|jpeg|avif|mp4|webm)$/;
	const files = publishedFiles();

	it("holds only web files and the headers file", () => {
		expect(files.length).toBeGreaterThan(0);
		const other = files.filter((f) => f !== "_headers" && !WEB_FILE.test(f));
		expect(other).toEqual([]);
	});

	it("holds no dotfiles or dot folders", () => {
		expect(files.filter((f) => f.split(/[\\/]/).some((part) => part.startsWith(".")))).toEqual([]);
	});

	it("serves a favicon.ico for browsers that ask for it by name", () => {
		expect(files).toContain("favicon.ico");
		expect(readFileSync(join(SITE, "favicon.ico")).subarray(0, 4)).toEqual(
			Buffer.from([0, 0, 1, 0]),
		);
	});
});

describe("the tab icon", () => {
	// The app icon (assets/orbitutor-logo.svg) has a dark tile with a wide
	// margin, so it looked small in a browser tab. favicon.svg is the glyph
	// only, nearly full size, in the Grove green of each color mode.
	const svg = readFileSync(join(SITE, "favicon.svg"), "utf8");
	const fill = (block: string) => block.match(/fill:\s*(#[0-9a-f]{6})/i)?.[1].toLowerCase();
	const darkAt = svg.indexOf("@media (prefers-color-scheme:dark)");

	it.each(PAGES)("is the SVG icon of %s", (name) => {
		const page = readFileSync(join(SITE, name), "utf8");
		expect(page).toMatch(/<link rel="icon" href="\/?favicon\.svg" type="image\/svg\+xml" \/>/);
	});

	it("uses the Grove primary green of each mode", () => {
		expect(darkAt).toBeGreaterThan(0);
		expect(fill(svg.slice(0, darkAt))).toBe(light.primary);
		expect(fill(svg.slice(darkAt))).toBe(dark.primary);
	});

	it("passes WCAG non-text contrast (3:1) on the page color of each mode", () => {
		expect(contrast(light.primary, light.bg)).toBeGreaterThanOrEqual(3);
		expect(contrast(dark.primary, dark.bg)).toBeGreaterThanOrEqual(3);
	});

	it("loads nothing and runs nothing", () => {
		expect(svg).not.toMatch(/<script|href=|url\(|@import/i);
	});
});

const TEXT_PAIRS: [string, string][] = [
	["text", "bg"],
	["text", "panel"],
	["text", "badge-bg"],
	["text", "code-bg"],
	["strong", "bg"],
	["strong", "panel"],
	["muted", "bg"],
	["muted", "panel"],
	["accent", "bg"],
	["accent", "panel"],
	["on-primary", "primary"],
	["on-primary", "primary-hover"],
];

describe.each([
	["light", light],
	["dark", dark],
])("the %s colors", (_mode, p) => {
	it.each(TEXT_PAIRS)("%s on %s passes WCAG AA (4.5:1)", (fg, bg) => {
		expect(p[fg]).toBeDefined();
		expect(p[bg]).toBeDefined();
		expect(contrast(p[fg], p[bg])).toBeGreaterThanOrEqual(4.5);
	});

	it("uses the Grove palette values", () => {
		expect(p.bg).toBe(_mode === "light" ? "#faf9f5" : "#141414");
		expect(p.primary).toBe(_mode === "light" ? "#0b7a4b" : "#2fd08a");
	});
});
