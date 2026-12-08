#!/usr/bin/env node
/**
 * The shared static files (packages/ui/public: fonts, the audio worklet, the
 * plugin loader, provider logos) are served by every app from its own
 * public/ folder: Next serves only an app's public/, and the standalone
 * payloads copy only that folder. This copies them into an app's public/;
 * each app runs it before `next dev` and `next build` and git-ignores the
 * copies (docs/web-app/RESTRUCTURE.md, "Shared static files").
 *
 *   node packages/ui/scripts/sync-public.mjs <appDir>          copy (only what changed)
 *   node packages/ui/scripts/sync-public.mjs <appDir> --check  exit 1 when the app's
 *        copies are missing, differ, or include a file packages/ui/public no longer has
 */
import fs from "node:fs";
import path from "node:path";

export const SOURCE = path.resolve(import.meta.dirname, "../public");

/** Every shared file, as a posix path relative to packages/ui/public. */
export function sharedFiles(dir = SOURCE, prefix = "") {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		return entry.isDirectory() ? sharedFiles(path.join(dir, entry.name), rel) : [rel];
	}).sort();
}

/** The top-level names under public/ this script owns in an app (its .gitignore lists them). */
export const managedEntries = () => fs.readdirSync(SOURCE).sort();

/** What is out of sync in `appDir/public`: missing or changed copies, and stale files. */
export function drift(appDir) {
	const target = path.join(appDir, "public");
	const files = sharedFiles();
	const problems = [];
	for (const rel of files) {
		const copy = path.join(target, rel);
		if (!fs.existsSync(copy)) problems.push(`missing ${rel}`);
		else if (!fs.readFileSync(copy).equals(fs.readFileSync(path.join(SOURCE, rel)))) problems.push(`changed ${rel}`);
	}
	const shared = new Set(files);
	for (const entry of managedEntries()) {
		const copy = path.join(target, entry);
		if (!fs.existsSync(copy) || !fs.statSync(copy).isDirectory()) continue;
		for (const rel of sharedFiles(copy, entry)) if (!shared.has(rel)) problems.push(`stale ${rel}`);
	}
	return problems;
}

/** Copy the shared files into `appDir/public` and remove stale copies. Returns what changed. */
export function sync(appDir) {
	const target = path.join(appDir, "public");
	const changed = [];
	for (const problem of drift(appDir)) {
		const [kind, rel] = problem.split(" ");
		const copy = path.join(target, rel);
		if (kind === "stale") fs.rmSync(copy);
		else {
			fs.mkdirSync(path.dirname(copy), { recursive: true });
			fs.copyFileSync(path.join(SOURCE, rel), copy);
		}
		changed.push(problem);
	}
	return changed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
	const [appArg, flag] = process.argv.slice(2);
	if (!appArg) {
		console.error("usage: sync-public.mjs <appDir> [--check]");
		process.exit(2);
	}
	const appDir = path.resolve(appArg);
	if (flag === "--check") {
		const problems = drift(appDir);
		for (const problem of problems) console.error(`[sync-public] ${path.relative(process.cwd(), appDir) || "."}/public: ${problem}`);
		if (problems.length) console.error("[sync-public] run: node packages/ui/scripts/sync-public.mjs <appDir>");
		process.exit(problems.length ? 1 : 0);
	}
	for (const change of sync(appDir)) console.log(`[sync-public] ${change}`);
}
