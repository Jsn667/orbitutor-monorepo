#!/usr/bin/env node
/**
 * After `next build`: complete the standalone server (Next leaves these
 * copies to the deployer; docs: output "standalone").
 *
 *  1. Refuse a payload that traced dev secrets (auth.json, credential files,
 *     .env files) — the same guard as the desktop's build-server.mjs.
 *  2. `.next/static` and `public/` next to the server.
 *  3. The built Core plugins (`packages/server/core-plugins`, from
 *     `npm run plugins:build-core`) and their catalog (`core-plugins.json`,
 *     read by path at runtime), validated against this app's version
 *     before and after the copy: the plugin host loads them by path from the
 *     package folder, outside Next's module graph.
 *
 * Uses ORBITUTOR_WEB_DIST_DIR like next.config.ts (default .next).
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const WEB = path.resolve(import.meta.dirname, "..");
const REPO = path.resolve(WEB, "..", "..");
const SERVER = path.join(REPO, "packages", "server");
const dist = process.env.ORBITUTOR_WEB_DIST_DIR || ".next";
const standalone = path.join(WEB, dist, "standalone");
const server = path.join(standalone, "apps", "web");
if (!fs.existsSync(path.join(server, "server.js"))) throw new Error(`[standalone-assets] no standalone server in ${path.relative(WEB, server)}: run next build first`);

// 1) Never ship dev secrets the tracer swept in.
const SECRET = /^(auth\.json|chatgpt-credentials\.json.*|github-copilot-credentials\.json.*|xai-credentials\.json.*|\.env(\..*)?)$/;
for (const entry of fs.readdirSync(standalone, { recursive: true, withFileTypes: true })) {
	if (!entry.isFile() || !SECRET.test(entry.name)) continue;
	if (entry.name.startsWith(".env") && entry.name.endsWith(".example")) continue;
	const file = path.relative(standalone, path.join(entry.parentPath, entry.name));
	if (file.split(path.sep).includes("node_modules")) continue;
	console.error(`[standalone-assets] REFUSING: the standalone output contains ${file}; check outputFileTracingExcludes.`);
	process.exit(1);
}

// 2) Static files and public/.
fs.cpSync(path.join(WEB, dist, "static"), path.join(server, dist, "static"), { recursive: true });
if (fs.existsSync(path.join(WEB, "public"))) fs.cpSync(path.join(WEB, "public"), path.join(server, "public"), { recursive: true });

// 3) The Core plugins, checked against this app's version.
const { validateCorePackages } = await import(pathToFileURL(path.join(SERVER, "scripts", "build-core-plugins.mjs")).href);
const appVersion = JSON.parse(fs.readFileSync(path.join(WEB, "package.json"), "utf8")).version;
const core = path.join(SERVER, "core-plugins");
const packaged = path.join(standalone, "packages", "server", "core-plugins");
validateCorePackages(SERVER, core, appVersion);
fs.rmSync(packaged, { recursive: true, force: true });
fs.cpSync(core, packaged, { recursive: true });
fs.copyFileSync(path.join(SERVER, "core-plugins.json"), path.join(standalone, "packages", "server", "core-plugins.json"));
validateCorePackages(SERVER, packaged, appVersion);

console.log(`[standalone-assets] static, public/ and the Core plugins copied into ${path.relative(WEB, standalone)}`);
