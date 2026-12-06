// Rewrites imports of the old desktop core paths (src/core, components/session-core.ts,
// lib/svg-image-source.ts) to the @orbitutor/core workspace package.
//
// Run from the repo root after the monorepo move and after each upstream sync
// (scripts/sync-upstream.sh): node scripts/codemod-core-imports.ts [--check]
// --check only lists the files that would change and exits 1 if there are any.
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const DESKTOP = path.join(ROOT, "apps/desktop");
const EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const SKIP_DIRS = new Set(["node_modules", ".next", "dist", "dist-personal", ".git", "out"]);
const check = process.argv.includes("--check");

/** Maps a path relative to the old desktop root to its @orbitutor/core specifier. */
function coreSpecifier(oldPath: string): string | null {
	const p = oldPath.replace(/\\/g, "/").replace(/\.(ts|tsx|js|mjs)$/, "");
	if (p === "components/session-core") return "@orbitutor/core/session-core";
	if (p === "lib/svg-image-source") return "@orbitutor/core/svg-image-source";
	if (p === "src/core" || p === "src/core/index") return "@orbitutor/core";
	if (p.startsWith("src/core/")) return `@orbitutor/core/${p.slice("src/core/".length)}`;
	return null;
}

function rewriteSpecifier(file: string, spec: string): string | null {
	if (spec.startsWith("@/")) return coreSpecifier(spec.slice(2));
	if (!spec.startsWith(".")) return null;
	const resolved = path.relative(DESKTOP, path.resolve(path.dirname(file), spec));
	if (resolved.startsWith("..")) return null;
	return coreSpecifier(resolved);
}

// from "x" / import "x" / import("x") / require("x") / vi.mock("x")-style calls.
const SPEC_RE = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\brequire\.resolve\s*\(\s*)(["'])([^"'\n]+)\2/g;

function* walk(dir: string): Generator<string> {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (SKIP_DIRS.has(entry.name)) continue;
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) yield* walk(full);
		else if (EXTS.has(path.extname(entry.name))) yield full;
	}
}

let changed = 0;
let sites = 0;
for (const file of walk(DESKTOP)) {
	const src = fs.readFileSync(file, "utf8");
	let count = 0;
	const out = src.replace(SPEC_RE, (match, head: string, quote: string, spec: string) => {
		const next = rewriteSpecifier(file, spec);
		if (!next) return match;
		count++;
		return `${head}${quote}${next}${quote}`;
	});
	if (out === src) continue;
	changed++;
	sites += count;
	if (check) console.log(path.relative(ROOT, file));
	else fs.writeFileSync(file, out);
}
console.log(`${check ? "would rewrite" : "rewrote"} ${sites} imports in ${changed} files`);
if (check && changed) process.exit(1);
