/**
 * build-server.mjs — curate the Electron shell's server payload.
 *
 * `next build` (output: "standalone") produces .next/standalone/ with
 * server.js + the traced node_modules subset, but leaves two pieces
 * outside that the docs require us to copy: public/ and .next/static/.
 * This script finishes the job and sanity-checks the result — including
 * the exclusion that keeps the repo's real data/ OUT of the bundle
 * (see next.config.ts outputFileTracingExcludes). It also removes exact
 * build-only paths the tracer sweeps in: plugin authoring projects,
 * old installers and the development Electron runtime. Broad trace exclusions break externals.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { buildPluginAuthoring } from "./build-plugin-authoring.mjs";
import { findPayloadLeaks } from "./lib/payload-guard.mjs";
import { payloadApp } from "./lib/payload-app.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const STANDALONE = path.join(ROOT, ".next", "standalone");

const copyTree = (from, to) => {
	fs.cpSync(from, to, { recursive: true });
};

const exists = (p) => fs.existsSync(p);

// Monorepo layout: when the app sits in a workspace (apps/desktop of the
// OrbiTutor monorepo), Next traces from the workspace root and nests the app
// in the payload (standalone/apps/desktop/server.js) next to the hoisted
// standalone/node_modules. The app must stay there: Turbopack resolves its
// baked file paths ("apps/desktop/src/…") from the payload root. APP is the
// app's folder in the payload; step 5 adds a root server.js that starts it.
const APP = payloadApp(STANDALONE, ROOT);

// The shared server package (@orbitutor/server, packages/server): the plugin
// sources, the Core plugin build, the plugin loader sidecar and the prompts
// the server opens by path. In a single-folder layout (the payload test
// fixtures) the app holds them itself. SERVER_PAYLOAD is its folder in the
// payload: Next traces packages/server/** to the same repo-relative place.
// Restructure stream A keeps this script's steps; stream C re-points it.
const SERVER = exists(path.join(ROOT, "scripts", "build-core-plugins.mjs")) ? ROOT : path.resolve(ROOT, "..", "..", "packages", "server");
const SERVER_PAYLOAD = SERVER === ROOT ? APP : path.join(path.dirname(path.dirname(APP)), path.relative(path.dirname(path.dirname(ROOT)), SERVER));
const LOADER = SERVER === ROOT ? path.join("scripts", "plugin-loader.cjs") : path.join("runtime", "plugin-loader.cjs");

if (!exists(path.join(APP, "server.js"))) {
	console.error("[build-server] .next/standalone/server.js missing — run `next build` first (output: 'standalone').");
	process.exit(1);
}

// 1) Static assets: public/ → standalone/public, .next/static → standalone/.next/static
const staticFrom = path.join(ROOT, ".next", "static");
const staticTo = path.join(APP, ".next", "static");
if (!exists(staticFrom)) {
	console.error("[build-server] .next/static missing — the build looks incomplete.");
	process.exit(1);
}
copyTree(staticFrom, staticTo);
if (exists(path.join(ROOT, "public"))) {
	copyTree(path.join(ROOT, "public"), path.join(APP, "public"));
}

// 2) Safety: the repo's real data/ must NEVER ride along in the bundle.
if ([STANDALONE, APP].some((dir) => exists(path.join(dir, "data")))) {
	console.error("[build-server] REFUSING: standalone contains a data/ directory — repo session data would ship in the app.");
	console.error("             Check outputFileTracingExcludes in next.config.ts.");
	process.exit(1);
}

// 2b) Safety: the repo's dev SECRETS must never ride along either — the
// same trace sweep that catches data/ shipped the repo-root auth.json
// (the DEV BYOK key store, 0600) byte-identical into the DMG (caught in
// the 2026-10-08 payload audit; excluded in next.config.ts — this guard
// makes a regression loud instead of silent).
for (const dir of new Set([STANDALONE, APP])) {
const subscriptionSecrets = fs.readdirSync(dir).filter((name) => /^(chatgpt|github-copilot|xai)-credentials\.json/.test(name));
for (const secret of ["auth.json", ...subscriptionSecrets, ".env", ".env.local"]) {
	if (exists(path.join(dir, secret))) {
		console.error(`[build-server] REFUSING: standalone contains ${secret} — dev secrets would ship in the app.`);
		console.error("             Check outputFileTracingExcludes in next.config.ts.");
		process.exit(1);
	}
}
}

// Assemble plugin assets only after refusing unsafe traced data/credentials.
// Runtime native plugin loader is deliberately outside Next's module graph.
// Copy it explicitly: external plugin entries must be loaded by native Node,
// not interpreted as build-time imports by webpack/Turbopack.
copyTree(path.join(SERVER, LOADER), path.join(SERVER_PAYLOAD, LOADER));
try {
	const { validateCorePackages } = await import(pathToFileURL(path.join(SERVER, "scripts", "build-core-plugins.mjs")).href);
	const appVersion = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
	const core = path.join(SERVER, "core-plugins"), packagedCore = path.join(SERVER_PAYLOAD, "core-plugins");
	validateCorePackages(SERVER, core, appVersion);
	fs.rmSync(packagedCore, { recursive: true, force: true });
	copyTree(core, packagedCore);
	validateCorePackages(SERVER, packagedCore, appVersion);
} catch (error) {
	console.error("[build-server] REFUSING: Core plugin payload is missing or unsafe. Run npm run plugins:build-core.", error);
	process.exit(1);
}

// Reassemble from current source, never reuse a potentially stale dev download.
// Ship the complete portable skill plus its static ZIP; no application toolchain.
buildPluginAuthoring({ root: ROOT, server: SERVER, standalone: APP === STANDALONE ? true : APP });

// 2c) Payload curation (2026-10-11): the trace sweep can copy repo-root
// plugins/ (authoring sources/tests), dist/ and dist-personal/ (previous builds), and the development Electron
// runtime (the demo helper's dev-only require). Neither belongs in the
// server: packaged helpers use process.execPath, the app's own binary.
// Remove ONLY these standalone-root paths AFTER tracing — excluding a
// generic dist/** earlier broke pi-ai / pi-agent-core's runtime dist/.
// Never touch ROOT/dist or ROOT/node_modules/electron (the running app
// and the build runtime); native canvas/resvg packages stay untouched.
// tests/ (security follow-up 2, 0.9.0): the repo test suite and its fixtures,
// including a test TLS key. Only the root folder goes: the authoring bundle
// keeps the tests of its example plugins on purpose.
const serverBuildOnly = SERVER_PAYLOAD === APP ? [] : ["plugins", "tests", "dist"].map((e) => [SERVER_PAYLOAD, e]);
for (const [dir, extra] of [...["plugins", "dist", "dist-personal", "tests", path.join("node_modules", "electron")].map((e) => [APP, e]), ...serverBuildOnly, [STANDALONE, path.join("node_modules", "electron")]]) {
	const target = path.join(dir, extra);
	if (exists(target)) {
		fs.rmSync(target, { recursive: true, force: true });
		console.log(`[build-server] removed build-only payload: ${path.relative(STANDALONE, target)}`);
	}
}

// 3) Sanity: the runtime-read prompt assets must be present (the teacher
//    agent reads them from disk at request time).
for (const asset of [
	path.join(SERVER_PAYLOAD, LOADER),
	path.join(APP, "public", "plugin-loader.js"),
	path.join(SERVER_PAYLOAD, "src", "agent", "system-prompt.md"),
	path.join(SERVER_PAYLOAD, "src", "agent", "prompts", "teacher", "20-teaching.md"),
	path.join(SERVER_PAYLOAD, "src", "agent", "prompts", "side-chat", "00-base.md"),
	path.join(SERVER_PAYLOAD, "src", "agent", "prompts", "side-chat", "90-style.md"),
]) {
	if (!exists(asset)) {
		console.error(`[build-server] prompt asset missing from the trace: ${asset}`);
		process.exit(1);
	}
}

// 4) Safety: no repo tests/ and no *.pem file (a key or certificate) may
//    ship. Runs last, so it also covers the files that steps 1-2 copied in.
const leaks = findPayloadLeaks(STANDALONE);
if (leaks.length) {
	console.error(`[build-server] REFUSING: standalone contains files that must not ship: ${leaks.join(", ")}`);
	console.error("             Remove them in step 2c or exclude them in next.config.ts.");
	process.exit(1);
}

// 5) Monorepo layout: the Electron shell, electron-builder.yml and the smoke
//    scripts start standalone/server.js. Give them one that starts the nested
//    app server (which chdir()s into its own folder). The package.json keeps
//    this file CommonJS whatever package.json is above the payload.
if (APP !== STANDALONE) {
	const entry = path.relative(STANDALONE, path.join(APP, "server.js")).split(path.sep).join("/");
	fs.writeFileSync(path.join(STANDALONE, "server.js"), `// Written by scripts/build-server.mjs: the app server is nested in the monorepo payload.\nrequire("./${entry}");\n`);
	fs.writeFileSync(path.join(STANDALONE, "package.json"), `${JSON.stringify({ private: true, type: "commonjs" })}\n`);
	console.log(`[build-server] payload root server.js starts ${entry}`);
}

console.log("[build-server] server payload ready:", STANDALONE);