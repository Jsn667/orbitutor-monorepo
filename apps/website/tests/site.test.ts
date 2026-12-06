/**
 * The OrbiTutor website (orbitutor.com), served by `next start` from the
 * production build (`npm test` builds first). Ported from the static site's
 * tests (issue 22 phase B2): the pages load nothing from other hosts, every
 * local link and file exists, the downloads point at the desktop release,
 * and every text pair of both color modes passes WCAG AA. The pages now run
 * Next's own scripts, so the "no scripts" check became "only nonce scripts".
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join, relative } from "node:path";
import { after, before, describe, it } from "node:test";

const APP = join(import.meta.dirname, "..");
const PUBLIC = join(APP, "public");
const css = readFileSync(join(APP, "app", "globals.css"), "utf8");
const staticHeaders = readFileSync(join(PUBLIC, "_headers"), "utf8");

let server: ChildProcess;
let base = "";
const pages: Record<string, { html: string; headers: Headers; status: number }> = {};

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const probe = createServer();
		probe.once("error", reject);
		probe.listen(0, "127.0.0.1", () => {
			const { port } = probe.address() as { port: number };
			probe.close(() => resolve(port));
		});
	});
}

before(async () => {
	assert.ok(
		existsSync(join(APP, ".next", "BUILD_ID")),
		"run `npm run build` first (npm test does)",
	);
	const port = await freePort();
	base = `http://127.0.0.1:${port}`;
	const next = createRequire(import.meta.url).resolve("next/dist/bin/next");
	server = spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", String(port)], {
		cwd: APP,
		env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
		stdio: "ignore",
	});
	for (let i = 0; ; i++) {
		try {
			await fetch(base);
			break;
		} catch {
			if (i > 100) throw new Error("next start did not answer");
			await new Promise((r) => setTimeout(r, 200));
		}
	}
	for (const path of ["/", "/no-such-page"]) {
		const res = await fetch(base + path);
		pages[path] = { html: await res.text(), headers: res.headers, status: res.status };
	}
});

after(() => {
	server?.kill();
});

const PAGES = ["/", "/no-such-page"];
const home = () => pages["/"].html;

function attributes(page: string, name: string): string[] {
	return [...page.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((m) => m[1]);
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
 * The desktop downloads: GitHub release files of the monorepo, named as
 * electron-builder names them (apps/desktop/electron-builder.yml, plus the
 * Mac names that the fork's Mac release script sets).
 */
const RELEASE =
	"https://github.com/Jsn667/orbitutor-monorepo/releases/download/v(\\d+\\.\\d+\\.\\d+)/";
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

/** The nonce of the page's content security policy header. */
function nonceOf(headers: Headers): string {
	return headers.get("content-security-policy")?.match(/'nonce-([^']+)'/)?.[1] ?? "";
}

for (const path of PAGES) {
	describe(`the page ${path}`, () => {
		it("runs only its own nonce scripts under a strict content security policy", () => {
			const { html, headers } = pages[path];
			const csp = headers.get("content-security-policy") ?? "";
			assert.match(csp, /^default-src 'none';/);
			assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|https?:|\*/);
			const nonce = nonceOf(headers);
			assert.ok(nonce.length > 0);
			const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
			assert.ok(scripts.length > 0, "Next hydrates the page with its own scripts");
			for (const tag of scripts) {
				assert.ok(tag.includes(`nonce="${nonce}"`), tag);
				const src = tag.match(/\ssrc="([^"]*)"/)?.[1];
				if (src) assert.match(src, /^\/_next\//);
			}
		});

		it("loads every image, clip, script, style and icon from this site", async () => {
			const { html } = pages[path];
			const loaded = [
				...attributes(html, "src"),
				...attributes(html, "srcset"),
				...attributes(html, "poster"),
			];
			// A canonical link names the page's address; the browser does not load it.
			const links = [...html.matchAll(/<link [^>]*href="([^"]*)"/g)]
				.filter((m) => !m[0].includes('rel="canonical"'))
				.map((m) => m[1]);
			assert.ok(loaded.length + links.length > 0);
			for (const url of [...loaded, ...links]) {
				assert.doesNotMatch(url, /^(https?:)?\/\//);
				const res = await fetch(new URL(url.replaceAll("&amp;", "&"), base + "/"));
				await res.arrayBuffer();
				assert.equal(res.status, 200, url);
			}
		});

		it("plays each demo clip muted and inline, with a poster image", () => {
			for (const m of pages[path].html.matchAll(/<video\b[^>]*>/g)) {
				for (const attr of ["muted", "playsinline", "poster="])
					assert.ok(m[0].toLowerCase().includes(attr), m[0]);
			}
		});

		it("links out only over HTTPS, with no store links and no stray downloads", () => {
			const hrefs = [...pages[path].html.matchAll(/<a\s[^>]*href="([^"]*)"/g)].map((m) => m[1]);
			for (const h of hrefs.filter((h) => !h.startsWith("#") && !h.startsWith("/"))) {
				assert.match(h, /^https:\/\//);
				assert.doesNotMatch(h, /apps\.apple\.com|testflight/i);
				// A file download must be an installer of the desktop release (see below).
				if (/\.(dmg|zip|exe|appimage|deb|pkg|msi)$/i.test(h)) assert.match(h, RELEASE_FILE);
			}
		});

		it("is the SVG tab icon's page", () => {
			assert.match(
				pages[path].html,
				/<link rel="icon" href="\/favicon\.svg" type="image\/svg\+xml"\/?>/,
			);
		});
	});
}

describe("the not-found page", () => {
	it("answers with status 404 and is not indexed", () => {
		assert.equal(pages["/no-such-page"].status, 404);
		assert.match(pages["/no-such-page"].html, /<meta name="robots" content="noindex"\/?>/);
		assert.match(pages["/no-such-page"].html, /<title>Page not found · OrbiTutor<\/title>/);
	});
});

describe("the home page", () => {
	it("points every page anchor at an element on the page", () => {
		const ids = new Set(attributes(home(), "id"));
		const anchors = attributes(home(), "href").filter((h) => h.startsWith("#"));
		assert.ok(anchors.length > 0);
		for (const a of anchors) assert.ok(ids.has(a.slice(1)), a);
	});

	it("keeps the AGPL notice and the LearnHarness credit", () => {
		for (const text of [
			"AGPL-3.0-only",
			"https://www.gnu.org/licenses/agpl-3.0.html",
			"https://github.com/amosblomqvist/learnharness",
			"https://learnharness.ai",
			"copyright Amos Blomqvist",
		])
			assert.ok(home().includes(text), text);
	});

	it("names orbitutor.com as its address", () => {
		// Next writes the root URL without its trailing slash; both name the same page.
		assert.match(home(), /<link rel="canonical" href="https:\/\/orbitutor\.com\/?"\/?>/);
		assert.match(home(), /<meta property="og:url" content="https:\/\/orbitutor\.com\/?"\/?>/);
	});

	it("links to the author's page with the other projects", () => {
		assert.ok(home().includes('href="https://www.christiangonzalezlopez.com"'));
	});

	it("links to the web app's sign-in page with plain links", () => {
		const signIn = [
			...home().matchAll(
				/<a\s[^>]*href="https:\/\/app\.orbitutor\.com\/sign-in"[^>]*>([^<]*)<\/a>/g,
			),
		].map((m) => m[1]);
		assert.deepEqual(signIn.sort(), ["Sign in", "Use on the web"]);
	});
});

describe("the desktop downloads", () => {
	const links = () => downloads(home());
	const version = () => links()[0]?.[1].match(new RegExp(`^${RELEASE}`))?.[1] ?? "";

	it("has one button for each platform, Mac Intel included", () => {
		assert.deepEqual(
			links()
				.map(([key]) => key)
				.sort(),
			Object.keys(PLATFORM_FILES).sort(),
		);
	});

	it("points each button at the release file of its platform, all of one version", () => {
		assert.match(version(), /^\d+\.\d+\.\d+$/);
		for (const [key, href] of links()) {
			const prefix = `https://github.com/Jsn667/orbitutor-monorepo/releases/download/v${version()}/`;
			assert.equal(href, prefix + PLATFORM_FILES[key](version()));
		}
	});

	it("names each button with its visible text first (WCAG label in name)", () => {
		const buttons = [...home().matchAll(/<a\s[^>]*data-download=[^>]*>([\s\S]*?)<\/a/g)];
		assert.equal(buttons.length, Object.keys(PLATFORM_FILES).length);
		for (const b of buttons) {
			const label = b[0].match(/aria-label="([^"]+)"/)?.[1] ?? "";
			const visible = b[1].replace(/\s+/g, " ").trim();
			assert.ok(visible.length > 0);
			assert.ok(label.startsWith(visible), `${label} / ${visible}`);
		}
	});

	it("shows Apple Silicon first and puts the others in the More versions panel", () => {
		const panel = home().match(/<details class="downloads-more">([\s\S]*?)<\/details>/)?.[1] ?? "";
		assert.ok(panel.includes("<summary>More versions</summary>"));
		const inside = downloads(panel).map(([key]) => key);
		assert.deepEqual(inside.sort(), ["linux-appimage", "linux-deb", "mac-x64", "windows-x64"]);
		assert.equal(links()[0][0], "mac-arm64");
	});

	it("keeps the panel open on wide screens only where the browser supports it", () => {
		// Without ::details-content support, the summary must stay visible,
		// or four downloads are hidden on wide screens.
		const guarded =
			css.match(/@supports selector\(::details-content\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
		assert.ok(guarded.includes(".downloads-more > summary"));
		assert.doesNotMatch(css.replace(guarded, ""), /\.downloads-more > summary \{\s*display: none/);
	});

	it("shows the same version and links its release notes", () => {
		assert.ok(home().includes(`<span class="badge" data-release-version="">v${version()}</span>`));
		assert.ok(
			home().includes(
				`href="https://github.com/Jsn667/orbitutor-monorepo/releases/tag/v${version()}"`,
			),
		);
	});

	it("tells Mac users how to find their chip and Windows users about SmartScreen", () => {
		for (const text of ["About This Mac", "SmartScreen", "chmod +x"])
			assert.ok(home().includes(text), text);
	});

	it("is the target of the Download link in the header", () => {
		assert.match(home(), /<a href="#download" class="nav-cta">Download<\/a>/);
		assert.ok(home().includes('id="download"'));
	});
});

describe("the response headers", () => {
	it("send a fresh nonce on each request", async () => {
		const again = await fetch(base + "/");
		await again.arrayBuffer();
		assert.notEqual(nonceOf(again.headers), nonceOf(pages["/"].headers));
	});

	it("keep the static site's policy for everything but scripts, plus frame-ancestors", () => {
		const page = pages["/"].headers.get("content-security-policy") ?? "";
		const sent = staticHeaders.match(/Content-Security-Policy: (.*)/)?.[1] ?? "";
		const withoutScripts = (policy: string) =>
			policy
				.split("; ")
				.filter((d) => !d.startsWith("script-src") && !d.startsWith("connect-src"))
				.sort();
		assert.deepEqual(withoutScripts(page), withoutScripts(sent));
		assert.ok(page.includes("frame-ancestors 'none'"));
	});

	it("isolate the page from other sites", () => {
		const { headers } = pages["/"];
		assert.equal(headers.get("referrer-policy"), "no-referrer");
		assert.equal(headers.get("x-content-type-options"), "nosniff");
		assert.equal(headers.get("cross-origin-opener-policy"), "same-origin");
		assert.equal(headers.get("cross-origin-resource-policy"), "same-origin");
		assert.equal(headers.get("x-powered-by"), null);
		for (const line of [
			"Referrer-Policy: no-referrer",
			"X-Content-Type-Options: nosniff",
			"Cross-Origin-Opener-Policy: same-origin",
			"Cross-Origin-Resource-Policy: same-origin",
		])
			assert.ok(staticHeaders.includes(line), line);
	});
});

/** Every file in the static folder, as a path relative to it. */
function publishedFiles(dir = PUBLIC): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		return entry.isDirectory() ? publishedFiles(path) : [relative(PUBLIC, path)];
	});
}

describe("the static folder", () => {
	// Cloudflare serves every file in public/. Only web files may be there:
	// no dotfiles (.env, .git), no source, config, docs or data files.
	const WEB_FILE = /\.(html|css|svg|ico|png|webp|jpg|jpeg|avif|mp4|webm)$/;
	const files = publishedFiles();

	it("holds only web files and the headers file", () => {
		assert.ok(files.length > 0);
		assert.deepEqual(
			files.filter((f) => f !== "_headers" && !WEB_FILE.test(f)),
			[],
		);
	});

	it("holds no dotfiles or dot folders", () => {
		assert.deepEqual(
			files.filter((f) => f.split(/[\\/]/).some((part) => part.startsWith("."))),
			[],
		);
	});

	it("serves a favicon.ico for browsers that ask for it by name", () => {
		assert.ok(files.includes("favicon.ico"));
		assert.deepEqual(
			readFileSync(join(PUBLIC, "favicon.ico")).subarray(0, 4),
			Buffer.from([0, 0, 1, 0]),
		);
	});
});

describe("the tab icon", () => {
	// The app icon (assets/orbitutor-logo.svg) has a dark tile with a wide
	// margin, so it looked small in a browser tab. favicon.svg is the glyph
	// only, nearly full size, in the Grove green of each color mode.
	const svg = readFileSync(join(PUBLIC, "favicon.svg"), "utf8");
	const fill = (block: string) => block.match(/fill:\s*(#[0-9a-f]{6})/i)?.[1].toLowerCase();
	const darkAt = svg.indexOf("@media (prefers-color-scheme:dark)");

	it("uses the Grove primary green of each mode", () => {
		assert.ok(darkAt > 0);
		assert.equal(fill(svg.slice(0, darkAt)), light.primary);
		assert.equal(fill(svg.slice(darkAt)), dark.primary);
	});

	it("passes WCAG non-text contrast (3:1) on the page color of each mode", () => {
		assert.ok(contrast(light.primary, light.bg) >= 3);
		assert.ok(contrast(dark.primary, dark.bg) >= 3);
	});

	it("loads nothing and runs nothing", () => {
		assert.doesNotMatch(svg, /<script|href=|url\(|@import/i);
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

for (const [mode, p] of [
	["light", light],
	["dark", dark],
] as const) {
	describe(`the ${mode} colors`, () => {
		for (const [fg, bg] of TEXT_PAIRS) {
			it(`${fg} on ${bg} passes WCAG AA (4.5:1)`, () => {
				assert.ok(p[fg] && p[bg], `${fg} / ${bg}`);
				assert.ok(contrast(p[fg], p[bg]) >= 4.5);
			});
		}

		it("uses the Grove palette values", () => {
			assert.equal(p.bg, mode === "light" ? "#faf9f5" : "#141414");
			assert.equal(p.primary, mode === "light" ? "#0b7a4b" : "#2fd08a");
		});
	});
}
