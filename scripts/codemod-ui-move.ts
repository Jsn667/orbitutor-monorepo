// Restructure stream B (docs/web-app/RESTRUCTURE.md, "Path contract"): moves the
// shared React code from apps/desktop into packages/ui (@orbitutor/ui) with
// `git mv`, and rewrites every import of a moved file across the repo.
//
//   apps/desktop/components/**                 → packages/ui/src/components/**
//   apps/desktop/lib/<client files>            → packages/ui/src/lib/
//   apps/desktop/lib/<pure files both use>     → packages/server/src/lib/ (stream A's target)
//   apps/desktop/public/<shared files>         → packages/ui/public/
//   apps/desktop/tests/<UI-only tests>         → packages/ui/tests/
//   apps/desktop/tests/<UI test helpers>       → packages/ui/tests/helpers/ (export "./testing/*")
//
// Specifiers: outside the package `@orbitutor/ui/<path under src>` (with the
// file extension, the export map is "./*": "./src/*"); inside it `#ui/<path>`
// for what was an `@/` import, and relative imports stay relative.
//
// Run from the repo root on the pre-move tree: node scripts/codemod-ui-move.ts [--dry]
// --dry prints the moves and rewrite counts without touching the tree.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const DESKTOP = "apps/desktop";
const UI = "packages/ui";
const SERVER = "packages/server";
const dry = process.argv.includes("--dry");

const CODE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const SKIP_DIRS = new Set(["node_modules", ".next", ".next-e2e", "dist", "dist-personal", ".git", "out", "core-plugins", ".turbo", ".expo", "android", "ios"]);
const SCAN_ROOTS = ["apps/desktop", "apps/web", "packages/ui", "packages/server", "packages/mobile-desktop-parity"];

/** Client lib files: only the UI uses them. */
const UI_LIB = ["utils.ts", "hosted-uploads.ts", "busy-retry.ts"];
/** Pure lib files the UI and the server both import: stream A moves them to
 * packages/server/src/lib; the UI imports them from there (lint allowlist). */
const SHARED_LIB = ["upload-types.ts", "notes-import-limits.ts"];
/** Test helpers the UI tests need; desktop tests that stay import them through
 * `@orbitutor/ui/testing/…`. */
const UI_HELPERS: Record<string, string> = {
	"tests/modal-dom.ts": "modal-dom.ts",
	"tests/interaction-layer-render.tsx": "interaction-layer-render.tsx",
	"tests/katex-html-fixture.ts": "katex-html-fixture.ts",
	"tests/helpers/plugin-chrome.tsx": "plugin-chrome.tsx",
};
/** Shared static files (served by both apps; copied into each app's public/). */
const SHARED_PUBLIC = ["fonts", "worklets", "siwc", "plugin-loader.js"];

const posix = (p: string) => p.split(path.sep).join("/");
const abs = (rel: string) => path.join(ROOT, rel);

function* walk(dir: string): Generator<string> {
	if (!fs.existsSync(abs(dir))) return;
	for (const entry of fs.readdirSync(abs(dir), { withFileTypes: true })) {
		if (SKIP_DIRS.has(entry.name)) continue;
		const rel = posix(path.join(dir, entry.name));
		if (entry.isDirectory()) yield* walk(rel);
		else yield rel;
	}
}
const tracked = new Set(execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean));

// ---------------------------------------------------------------- the moves
const moves = new Map<string, string>();
for (const file of walk(`${DESKTOP}/components`)) {
	// components/hosted/* too: shared components import its context and screens
	// (home, new-session, sidebar), so it cannot stay in the app until those
	// imports become slots (stream D1); D2 then moves it on to apps/web.
	if (!tracked.has(file)) continue;
	moves.set(file, `${UI}/src/${file.slice(DESKTOP.length + 1)}`);
}
for (const name of UI_LIB) moves.set(`${DESKTOP}/lib/${name}`, `${UI}/src/lib/${name}`);
for (const name of SHARED_LIB) moves.set(`${DESKTOP}/lib/${name}`, `${SERVER}/src/lib/${name}`);
for (const [from, to] of Object.entries(UI_HELPERS)) moves.set(`${DESKTOP}/${from}`, `${UI}/tests/helpers/${to}`);
for (const entry of SHARED_PUBLIC) {
	const base = `${DESKTOP}/public/${entry}`;
	const files = fs.statSync(abs(base)).isDirectory() ? [...walk(base)] : [base];
	for (const file of files) if (tracked.has(file)) moves.set(file, `${UI}/public/${file.slice(`${DESKTOP}/public/`.length)}`);
}
for (const file of walk(`${DESKTOP}/tests/fixtures/tool-rendering`)) moves.set(file, `${UI}/tests/fixtures/tool-rendering/${path.basename(file)}`);

// ------------------------------------------------------------ resolution
const SPEC_RE = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bnew URL\(\s*)(["'])([^"'\n]+)\2/g;
const EXT_CANDIDATES = ["", ".ts", ".tsx", ".js", ".mjs", ".cjs", "/index.ts", "/index.tsx"];

function resolveTarget(fileOld: string, spec: string): string | null {
	let base: string;
	if (spec.startsWith("@/")) {
		if (!fileOld.startsWith(`${DESKTOP}/`)) return null;
		base = `${DESKTOP}/${spec.slice(2)}`;
	} else if (spec.startsWith("./") || spec.startsWith("../")) {
		base = posix(path.normalize(path.join(path.dirname(fileOld), spec)));
	} else return null;
	for (const ext of EXT_CANDIDATES) {
		const candidate = base + ext;
		if (fs.existsSync(abs(candidate)) && fs.statSync(abs(candidate)).isFile()) return candidate;
	}
	return null;
}

const pkgOf = (p: string) => p.startsWith(`${UI}/`) ? UI : p.startsWith(`${SERVER}/`) ? SERVER : p.startsWith(`${DESKTOP}/`) ? DESKTOP : p.split("/").slice(0, 2).join("/");
const hasExt = (spec: string) => /\.(tsx?|mts|cts|jsx?|mjs|cjs|json|css)$/.test(spec);

function relativeSpec(fromFile: string, target: string, keepExt: boolean): string {
	let rel = posix(path.relative(path.dirname(fromFile), target));
	if (!rel.startsWith(".")) rel = `./${rel}`;
	return keepExt ? rel : rel.replace(/\.(tsx?|mts|jsx?|mjs)$/, "").replace(/\/index$/, "");
}

const violations: string[] = [];

function rewrite(fileOld: string, fileNew: string, spec: string, isUrl: boolean): string | null {
	const targetOld = resolveTarget(fileOld, spec);
	if (!targetOld) return null;
	const targetNew = moves.get(targetOld) ?? targetOld;
	if (targetNew === targetOld && fileNew === fileOld) return null;
	const from = pkgOf(fileNew), to = pkgOf(targetNew);
	// File reads (new URL) and same-package relative imports stay relative.
	if (isUrl || (from === to && !spec.startsWith("@/"))) {
		const next = relativeSpec(fileNew, targetNew, isUrl || hasExt(spec));
		return next === spec ? null : next;
	}
	if (to === UI) {
		if (targetNew.startsWith(`${UI}/src/`)) {
			const sub = targetNew.slice(`${UI}/src/`.length);
			return from === UI ? `#ui/${sub}` : `@orbitutor/ui/${sub}`;
		}
		if (targetNew.startsWith(`${UI}/tests/helpers/`)) {
			return from === UI ? relativeSpec(fileNew, targetNew, true) : `@orbitutor/ui/testing/${targetNew.slice(`${UI}/tests/helpers/`.length)}`;
		}
		violations.push(`${fileNew}: imports ${targetNew}`);
		return null;
	}
	if (to === SERVER) {
		const sub = targetNew.slice(`${SERVER}/src/`.length);
		return from === SERVER ? `#server/${sub}` : `@orbitutor/server/${sub}`;
	}
	if (to === DESKTOP) {
		if (from === DESKTOP) return spec.startsWith("@/") ? null : relativeSpec(fileNew, targetNew, hasExt(spec));
		violations.push(`${fileNew}: imports app file ${targetNew} (${spec})`);
		return null;
	}
	return null;
}

// --------------------------------------------------- UI-only test selection
function uiOnlyTest(file: string): boolean {
	const src = fs.readFileSync(abs(file), "utf8");
	let uiImports = 0;
	for (const m of src.matchAll(SPEC_RE)) {
		const target = resolveTarget(file, m[3]!);
		if (!target) continue;
		const moved = moves.get(target);
		if (!moved || !moved.startsWith(`${UI}/`)) return false;
		uiImports++;
	}
	return uiImports > 0;
}
for (const name of fs.readdirSync(abs(`${DESKTOP}/tests`))) {
	const file = `${DESKTOP}/tests/${name}`;
	if (!/\.test\.tsx?$/.test(name) || !tracked.has(file)) continue;
	if (uiOnlyTest(file)) moves.set(file, `${UI}/tests/${name}`);
}

// ----------------------------------------------------------------- rewrite
const outputs = new Map<string, string>();
let sites = 0;
for (const root of SCAN_ROOTS) {
	for (const fileOld of walk(root)) {
		if (!CODE_EXTS.has(path.extname(fileOld)) || !tracked.has(fileOld)) continue;
		const fileNew = moves.get(fileOld) ?? fileOld;
		const src = fs.readFileSync(abs(fileOld), "utf8");
		const out = src.replace(SPEC_RE, (match, head: string, quote: string, spec: string) => {
			const next = rewrite(fileOld, fileNew, spec, head.startsWith("new URL"));
			if (next === null) return match;
			sites++;
			return `${head}${quote}${next}${quote}`;
		});
		if (out !== src) outputs.set(fileOld, out);
	}
}

console.log(`${moves.size} files move, ${outputs.size} files get ${sites} rewritten specifiers.`);
const counts = new Map<string, number>();
for (const to of moves.values()) {
	const key = to.split("/").slice(0, 3).join("/");
	counts.set(key, (counts.get(key) ?? 0) + 1);
}
for (const [key, n] of counts) console.log(`  ${key}: ${n}`);
for (const v of violations) console.warn(`VIOLATION ${v}`);
if (dry) process.exit(0);

for (const [from, to] of moves) {
	fs.mkdirSync(path.dirname(abs(to)), { recursive: true });
	execFileSync("git", ["mv", from, to], { cwd: ROOT });
}
for (const [fileOld, content] of outputs) fs.writeFileSync(abs(moves.get(fileOld) ?? fileOld), content);
