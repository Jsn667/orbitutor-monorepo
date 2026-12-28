import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";
import { MAX_IMPORT_BODY_BYTES } from "@orbitutor/core/notes-import-limits";
import { pageCsp } from "./src/server/page-csp.ts";

/**
 * The Next config every app that serves @orbitutor/server's routes needs
 * (apps/desktop, apps/web): the native and runtime-loaded packages, the
 * tracing of files opened by path, the proxy body limit, the standalone
 * output, the network policy of the pages and the monorepo roots. `appDir`
 * is the consuming app's folder: Next resolves tracing globs from the project root, so package-relative
 * paths are rebased onto it. Spread it first; the app adds its own keys.
 */
const PACKAGE = import.meta.dirname;
const REPO = path.resolve(PACKAGE, "..", "..");

export function orbitutorNextConfig(appDir: string): NextConfig {
	const rel = (absolute: string) => path.relative(appDir, absolute).split(path.sep).join("/") || ".";
	/** A file glob in this package, relative to the consuming app. */
	const own = (glob: string) => rel(path.join(PACKAGE, glob));
	/** Where a package's folder is, relative to this app, the way Node finds it:
	 * the nearest node_modules up from here. In the OrbiTutor monorepo npm
	 * hoists most packages to the root node_modules ("../../node_modules/…");
	 * in a single-repo checkout they are in "node_modules/…". The tracing
	 * includes below are file globs, not imports, so they need the real path. */
	const modules = (name: string): string => {
		for (let dir = PACKAGE; ; dir = path.dirname(dir)) {
			const candidate = path.join(dir, "node_modules", name);
			if (existsSync(candidate)) return rel(candidate);
			if (dir === path.dirname(dir)) return rel(path.join(PACKAGE, "node_modules", name));
		}
	};

	return {
		// No transpilePackages: the workspace packages resolve to their real
		// folders (outside node_modules), which Turbopack compiles as app source.
		// Both apps build with Turbopack (no webpack build exists).
		// The shared packages live outside the app: trace and resolve from the
		// monorepo root (standalone output = .next/standalone/<repo layout>).
		outputFileTracingRoot: REPO,
		turbopack: { root: REPO },
		// Model output becomes part of a page: the browser must not let it load
		// from other hosts (docs/adr/0007-page-network-policy.md).
		headers: async () => [{ source: "/:path*", headers: [{ key: "Content-Security-Policy", value: pageCsp() }] }],
		// Leave multipart headroom above the 25 MiB file allowance. This is a
		// proxy buffer, not a rejection gate: the import route also bounds reads,
		// validates actual file bytes and handles incomplete multipart bodies.
		experimental: { proxyClientMaxBodySize: MAX_IMPORT_BODY_BYTES },
		// Desktop target (Electron wrapper, 2026-09-17): standalone output = a
		// self-contained .next/standalone/server.js the Electron shell spawns
		// on 127.0.0.1. Harmless for plain web deploys (extra build output).
		// The manual copies the docs require — public/ and .next/static — are
		// done by scripts/build-server.mjs.
		output: "standalone",
		// SAFETY (empirically verified 2026-09-17): without this, output file
		// tracing sweeps the repo's real data/ — chat records, graph ledgers —
		// INTO the standalone bundle. A shipped desktop app would carry the
		// developer's session data inside it.
		//
		// SECRETS (2026-10-08, caught in the payload audit): the same sweep
		// ships the repo-root auth.json — the DEV BYOK key store — byte-identical
		// into the DMG (the packaged app never reads it: the shell passes
		// LH_AUTH_FILE → userData). Excluded here; build-server.mjs also REFUSES
		// to package any standalone still containing it. .env* belt-and-braces
		// the same class. Next also copies loaded bare .env after tracing;
		// the build-server refusal remains required even with these excludes.
		//
		// ⚠ EXCLUDE PATTERNS ARE LOAD-BEARING IN WAYS THE DOCS DON'T DESCRIBE
		// (empirically established 2026-10-08): adding dir excludes like
		// "dist/**/*" / "./dist/**/*" for repo-root output dirs STRIPPED THE
		// server-external packages (pi-ai / pi-agent-core lost everything
		// under their dist/ — the traced copy collapsed to a bare package.json
		// and the packaged server died on ERR_MODULE_NOT_FOUND; openai/
		// @anthropic-ai — pi-ai's deps — vanished from the trace entirely).
		// Anchored "./"-prefixed forms behave the same. **/data/**/* fixes
		// suffix matching in Next's JavaScript collector, but NOT its native
		// Turbopack tracer: that still prunes gcp-metadata and its private deps.
		// Keep the narrow closure workaround below AND the native runtime gate.
		// Real SDK data/ directories still need their explicit includes too.
		// The recursive-DMG payload (repo dist/ swept into the bundle, shipping
		// the previous build inside the next) is instead prevented by the
		// desktop:dist clean step AND targeted post-trace curation in
		// scripts/build-server.mjs (2026-10-11): remove standalone-root dist/
		// and node_modules/electron/ (the demo helper's DEV runtime; packaged
		// helpers use the app's own binary). Runtime dependencies' dist/ dirs
		// stay intact, and the script guards against leaked data/keys.
		outputFileTracingExcludes: {
			"*": [
				"**/data/**/*",
				"auth.json",
				"chatgpt-credentials.json*",
				"github-copilot-credentials.json*",
				"xai-credentials.json*",
				".env*",
			],
		},
		// Empirically verified gaps (2026-09-17 standalone smoke): the tracer
		// misses JSON loaded via `import ... with { type: "json" }` attributes —
		// pi-ai's provider catalog (39 JSON files) vanished from the trace and
		// the server 500s on module load. Include the whole data dirs of the
		// runtime-loaded engine packages.
		// pdfjs-dist (sources v0 live smoke, 2026-09-19): its legacy build loads
		// the node fake worker (pdf.worker.mjs) and our standard_fonts dir via
		// runtime-resolved paths — invisible to the tracer. Bundling (without
		// serverExternalPackages below) additionally breaks the worker's
		// import.meta.url resolution inside .next/dev chunks — the live smoke
		// caught it; unit tests run unbundled and never see it.
		outputFileTracingIncludes: {
			"*": [
				// The standalone trace omitted this entire runtime-imported directory
				// in 0.3.0, so importing puppeteer-core failed before browser startup.
				`${modules("@puppeteer/browsers")}/lib/browser-data/**/*.js`,
				`${modules("pdfjs-dist")}/legacy/**/*`,
				`${modules("pdfjs-dist")}/standard_fonts/**/*`,
				// Wave E (2026-10-10): pdf_render paints via @napi-rs/canvas — its
				// platform binary (@napi-rs/canvas-<platform>-<arch>) is a dynamic
				// optional-dep require the tracer cannot see. Builds run per-OS and
				// npm installs only the current platform's binary, so this glob
				// resolves to exactly one Skia binary per build.
				`${modules("@napi-rs")}/canvas-*/**/*`,
				// The prompt files the agents read from disk per request (system
				// prompt, segments, the side model's base prompt) — directories no
				// import names.
				own("src/agent/system-prompt.md"),
				own("src/agent/prompts/**/*.md"),
				own("src/agent/prompts/side-chat/*.md"),
				// Pi-compatible image resizing runs in an unbundled worker. Photon
				// loads its colocated WASM through Node, also in packaged Electron.
				own("src/agent/image-processing/*.mjs"),
				own("src/agent/image-processing/LICENSE"),
				// The plugin loader sidecar, loaded by native Node outside Next's
				// module graph (src/resources.ts serverResource). The built Core
				// plugin packages are copied into the payload by the app's
				// packaging step (apps/desktop/scripts/build-server.mjs).
				own("runtime/plugin-loader.cjs"),
				`${modules("@silvia-odwyer/photon-node")}/**/*`,
				// Wave E stage 2: resvg rasterizes visual-maker SVGs natively; same
				// per-platform-binary story as the canvas above (one per build).
				`${modules("@resvg")}/resvg-js-*/**/*`,
				`${modules("@earendil-works/pi-ai")}/dist/providers/data/**/*`,
				// Public native OAuth factories load these flows through variable imports.
				// Electron main uses the same standalone SDK; the offline runtime gate
				// evaluates their real toAuth paths without login or provider requests.
				`${modules("@earendil-works/pi-ai")}/dist/auth/oauth/{load,github-copilot,xai,device-code,trusted-url}.js`,
				`${modules("@earendil-works/pi-ai")}/dist/utils/sleep.js`,
				`${modules("@earendil-works/pi-agent-core")}/dist/**/*.json`,
				// Next 16.3.2 native Turbopack applies unanchored excludes while
				// traversing modules; **/data/**/* still prunes gcp-metadata and
				// its private runtime chain. Includes are applied after traversal.
				// This is the verified GoogleAuth closure, not a general dep copy;
				// the offline native Pi gate must catch future SDK closure changes.
				`${modules("gcp-metadata")}/**/*`,
				`${modules("json-bigint")}/**/*`,
				`${modules("bignumber.js")}/**/*`,
			],
		},
		// Framework-free core lives in src/ (plain TS, imported by routes and CLI alike).
		// The pi engine must stay external: its providers are runtime-loaded Node
		// code (undici streams, catalog data) that breaks when bundled into routes.
		serverExternalPackages: [
			"@earendil-works/pi-ai",
			"@earendil-works/pi-agent-core",
			"pdfjs-dist", // sources v0: bundling breaks its node fake-worker path
			"@napi-rs/canvas", // native binding — bundling breaks the .node require
			"@silvia-odwyer/photon-node", // CJS loads its adjacent WASM from disk
			"@resvg/resvg-js", // native binding — same
		],
	};
}
