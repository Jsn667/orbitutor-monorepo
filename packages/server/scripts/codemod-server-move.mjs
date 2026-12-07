#!/usr/bin/env node
/**
 * Restructure stream A: move the desktop's shared Node code into
 * @orbitutor/server and rewrite every import of a moved file
 * (docs/web-app/RESTRUCTURE.md, "Path contract").
 *
 *   node packages/server/scripts/codemod-server-move.mjs --plan      print the moves, change nothing
 *   node packages/server/scripts/codemod-server-move.mjs --apply     git mv + rewrite imports
 *   node packages/server/scripts/codemod-server-move.mjs --rewrite <files…>
 *        rewrite only: specifiers in the given files that still name an old
 *        apps/desktop location (the desktop alias or `../src/…` paths) get the new one. For
 *        merging a branch written against the old layout.
 *
 * Specifiers: from an app, `@orbitutor/server/<path under src>` (tests:
 * `@orbitutor/server/testing/<path under tests>`); inside the package,
 * `#server/<path under src>`, or the old relative specifier when it still
 * points at the same file. A moved file that imports an app file (hosted
 * code, the desktop package.json) gets a relative path; --apply lists them.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const REPO = path.resolve(import.meta.dirname, "..", "..", "..");
const DESKTOP = path.join(REPO, "apps", "desktop");
const SERVER = path.join(REPO, "packages", "server");
const SRC = path.join(SERVER, "src");
const TESTS = path.join(SERVER, "tests");

const git = (...args) => execFileSync("git", args, { cwd: REPO, encoding: "utf8", maxBuffer: 1 << 28 });
const tracked = (dir) => git("ls-files", "-z", "--", dir).split("\0").filter(Boolean).map((f) => path.join(REPO, f));
const rel = (from, to) => path.relative(from, to).split(path.sep).join("/");
const under = (dir, file) => file === dir || file.startsWith(dir + path.sep);

// ── Hosted-only routes stay in apps/desktop (they move to apps/web in D2). ──
export const HOSTED_ROUTES = new Set([
	"/api/account/delete", "/api/account/export", "/api/auth/[...all]", "/api/auth/sign-in/start",
	"/api/uploads/finalize", "/api/uploads/fs/[...key]", "/api/uploads/presign", "/api/healthz",
]);
const SPIKE_ROUTES = new Set(["/api/runtime-check"]);
const SERVER_LIB = ["bounded-form-data.ts", "notes-import-limits.ts"];

/** Test files that test server code, the helpers they share, and their fixtures. */

function routeMoves() {
	const moves = [];
	for (const file of tracked("apps/desktop/app/api")) {
		if (path.basename(file) !== "route.ts") continue;
		const urlPath = "/" + rel(path.join(DESKTOP, "app"), path.dirname(file));
		if (HOSTED_ROUTES.has(urlPath) || SPIKE_ROUTES.has(urlPath)) continue;
		moves.push([file, path.join(SRC, "routes", urlPath.replace(/^\/api\//, "") + ".ts")]);
	}
	return moves;
}

// ── Import specifier scanning and resolution ──────────────────────────────
const SPEC = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|mock\.module\(\s*|\bimport\s*\(\s*\/\*[^*]*\*\/\s*)(["'])([^"'\n]+)\2/g;
const CODE = /\.(?:ts|tsx|mts|cts|mjs|cjs|js)$/;

function candidates(base) {
	return [base, `${base}.ts`, `${base}.tsx`, `${base}.mts`, `${base}.mjs`, `${base}.js`, `${base}.cjs`, path.join(base, "index.ts"), base.replace(/\.js$/, ".ts")];
}

function makeResolver(moveMap, phase) {
	const movedNew = new Map([...moveMap].map(([o, n]) => [n, o]));
	const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
	// Before the move a target exists at its old path; after, at its new one.
	const exists = (oldPath) => (phase === "before" ? isFile(oldPath) : isFile(moveMap.get(oldPath) ?? oldPath) && (moveMap.has(oldPath) || !movedNew.has(oldPath)));
	return function resolve(importerOld, spec) {
		const clean = spec.split("?")[0];
		let base;
		if (clean.startsWith("@/")) {
			if (!under(DESKTOP, importerOld)) return null;
			base = path.join(DESKTOP, clean.slice(2));
		} else if (clean.startsWith("./") || clean.startsWith("../") || clean === "." || clean === "..") {
			base = path.resolve(path.dirname(importerOld), clean);
		} else return null;
		for (const c of candidates(base)) if (exists(c)) return c;
		return null;
	};
}

/** The new specifier for `spec` (in a file moving oldF → newF) that resolves to oldT. */
function respecify({ spec, oldF, newF, oldT, newT, appImports }) {
	const query = spec.includes("?") ? spec.slice(spec.indexOf("?")) : "";
	const clean = spec.split("?")[0];
	const explicitExt = path.extname(clean) !== "" && oldT.endsWith(path.basename(clean));
	const relative = () => {
		let r = rel(path.dirname(newF), newT);
		if (!explicitExt) {
			if (path.basename(newT) === "index.ts" && !clean.endsWith("index")) r = path.dirname(r);
			else r = r.replace(/\.(ts|tsx|mts|mjs|js|cjs)$/, "");
		}
		return (r.startsWith(".") ? r : `./${r}`) + query;
	};
	const inPkgF = under(SERVER, newF), inPkgT = under(SERVER, newT);
	if (inPkgF && inPkgT) {
		const wasRelative = clean.startsWith(".");
		if (wasRelative && rel(path.dirname(oldF), oldT) === rel(path.dirname(newF), newT)) return spec;
		if (under(SRC, newT)) return `#server/${rel(SRC, newT)}${query}`;
		return relative();
	}
	if (!inPkgF && inPkgT) {
		if (under(SRC, newT)) return `@orbitutor/server/${rel(SRC, newT)}${query}`;
		if (under(TESTS, newT)) return `@orbitutor/server/testing/${rel(TESTS, newT)}${query}`;
		return relative();
	}
	if (inPkgF && !inPkgT) {
		appImports.push(`${rel(REPO, newF)} -> ${rel(REPO, newT)}`);
		return relative();
	}
	return spec;
}

function rewriteText(text, oldF, newF, resolve, moveMap, appImports) {
	return text.replace(SPEC, (whole, lead, quote, spec) => {
		const oldT = resolve(oldF, spec);
		if (!oldT) return whole;
		const newT = moveMap.get(oldT) ?? oldT;
		if (oldF === newF && oldT === newT) return whole;
		const next = respecify({ spec, oldF, newF, oldT, newT, appImports });
		return next === spec ? whole : `${lead}${quote}${next}${quote}`;
	});
}

// ── Route bodies: `export const GET = withUser(async function GET…)` → plain handlers ──
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"];
export function unwrapRoute(text, file) {
	const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
	const edits = [];
	const spec = { methods: [] };
	for (const stmt of sf.statements) {
		if (ts.isVariableStatement(stmt) && stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
			for (const decl of stmt.declarationList.declarations) {
				const name = decl.name.getText(sf);
				const init = decl.initializer;
				if (name === "dynamic" || name === "runtime" || name === "maxDuration") {
					spec[name] = JSON.parse(init.getText(sf).replace(/^'|'$/g, '"'));
					edits.push([stmt.getStart(sf), lineEnd(text, stmt.getEnd()), ""]);
					continue;
				}
				if (!METHODS.includes(name)) continue;
				spec.methods.push(name);
				if (!init || !ts.isCallExpression(init) || init.expression.getText(sf) !== "withUser" || init.arguments.length !== 1) {
					throw new Error(`${file}: ${name} is not withUser(handler)`);
				}
				if (stmt.declarationList.declarations.length !== 1) throw new Error(`${file}: several declarations in one export`);
				const arg = init.arguments[0];
				const argText = arg.getText(sf);
				const replacement = ts.isFunctionExpression(arg) && arg.name?.text === name ? `export ${argText}` : `export const ${name} = ${argText};`;
				edits.push([stmt.getStart(sf), stmt.getEnd(), replacement]);
			}
		}
		if (ts.isImportDeclaration(stmt) && stmt.importClause?.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
			const elements = stmt.importClause.namedBindings.elements;
			if (!elements.some((e) => e.name.text === "withUser")) continue;
			const rest = elements.filter((e) => e.name.text !== "withUser").map((e) => e.getText(sf));
			if (rest.length) {
				const nb = stmt.importClause.namedBindings;
				edits.push([nb.getStart(sf), nb.getEnd(), `{ ${rest.join(", ")} }`]);
			} else edits.push([stmt.getStart(sf), lineEnd(text, stmt.getEnd()), ""]);
		}
	}
	let out = text;
	// Segment config moves to the generated route file; a comment that only
	// introduced it stays here, harmless.
	for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0])) out = out.slice(0, start) + replacement + out.slice(end);
	return { text: out.replace(/^\n+/, ""), spec };
}
/** Just past the newline that ends the line `index` is on (when only whitespace follows). */
function lineEnd(text, index) {
	const m = /^[ \t]*\r?\n/.exec(text.slice(index));
	return m ? index + m[0].length : index;
}

// ── The plan ──────────────────────────────────────────────────────────────
function planMoves() {
	const moves = [];
	for (const f of tracked("apps/desktop/src")) {
		const r = rel(path.join(DESKTOP, "src"), f);
		if (r.startsWith("server/hosted/") || r.startsWith("store/pg/")) continue;
		moves.push([f, path.join(SRC, r)]);
	}
	moves.push([path.join(DESKTOP, "config.ts"), path.join(SRC, "config.ts")]);
	for (const lib of SERVER_LIB) moves.push([path.join(DESKTOP, "lib", lib), path.join(SRC, "lib", lib)]);
	moves.push(...routeMoves());

	// Tests: a .ts test (or helper) moves when every local import is moved
	// code or another moving test file. .tsx tests are UI tests (stream B).
	const map = new Map(moves);
	const resolve = makeResolver(map, "before");
	const testFiles = tracked("apps/desktop/tests").filter((f) => /\.ts$/.test(f) && !f.includes(`${path.sep}fixtures${path.sep}`));
	const deps = new Map(testFiles.map((f) => {
		const text = fs.readFileSync(f, "utf8");
		const out = new Set();
		for (const m of text.matchAll(SPEC)) { const t = resolve(f, m[3]); if (t) out.add(t); }
		return [f, out];
	}));
	const pathy = (f) => fs.readFileSync(f, "utf8").replace(SPEC, "");
	const moving = new Set(testFiles);
	for (let changed = true; changed;) {
		changed = false;
		for (const f of moving) {
			const bad = [...deps.get(f)].some((t) => {
				if (map.has(t)) return false;
				if (moving.has(t)) return false;
				const r = rel(DESKTOP, t);
				if (r.startsWith("..")) return false; // node_modules, packages
				if (r.startsWith("plugins/")) return false; // moves with the plugins
				return true;
			}) || /\bhosted\b|hosted-pg|hosted-session|next-dev-server|electron|proxy\.ts|scripts\//.test(path.basename(f)) || DESKTOP_ONLY_PATHS.test(pathy(f));
			// A test that tests no server code (core-only) stays where it is.
			const touchesServer = [...deps.get(f)].some((t) => map.has(t) || (moving.has(t) && t !== f));
			if (bad || (!touchesServer && !f.includes(`${path.sep}helpers${path.sep}`) && !f.includes(`${path.sep}store-contract${path.sep}`))) { moving.delete(f); changed = true; }
		}
	}
	// Helpers nobody moving needs stay.
	for (const f of [...moving]) {
		if (!f.includes(`${path.sep}helpers${path.sep}`) && !f.includes(`${path.sep}store-contract${path.sep}`)) continue;
		const usedByMoving = [...moving].some((g) => deps.get(g).has(f));
		if (!usedByMoving) moving.delete(f);
	}
	for (const f of moving) moves.push([f, path.join(TESTS, rel(path.join(DESKTOP, "tests"), f))]);
	return moves;
}
/** Tests that read desktop-only files by path stay with the desktop. */
const DESKTOP_ONLY_PATHS = /["'`](?:\.\.\/)?(?:electron|components|e2e|app)\/|next\.config|build-server|desktop-payload|electron-builder/;

function main() {
	const [mode, ...rest] = process.argv.slice(2);
	if (mode === "--rewrite") {
		const moves = new Map(planMovesFromHistory());
		const resolve = makeResolver(moves, "after");
		const appImports = [];
		for (const f of rest.map((f) => path.resolve(f))) {
			const text = fs.readFileSync(f, "utf8");
			const out = rewriteText(text, f, f, resolve, moves, appImports);
			if (out !== text) { fs.writeFileSync(f, out); console.log(`rewrote ${rel(REPO, f)}`); }
		}
		return;
	}
	const moves = planMoves();
	if (mode === "--plan") {
		const groups = {};
		for (const [from, to] of moves) {
			const k = rel(REPO, from).split("/").slice(0, 3).join("/");
			(groups[k] ??= []).push(`${rel(REPO, from)} -> ${rel(REPO, to)}`);
		}
		for (const [k, v] of Object.entries(groups)) console.log(`${k}: ${v.length}`);
		if (rest.includes("--verbose")) for (const [from, to] of moves) console.log(`  ${rel(REPO, from)} -> ${rel(REPO, to)}`);
		return;
	}
	if (mode !== "--apply") throw new Error("usage: codemod-server-move.mjs --plan [--verbose] | --apply | --rewrite <files…>");

	const moveMap = new Map(moves);
	const resolve = makeResolver(moveMap, "before");
	const appImports = [];
	const roots = ["apps/desktop", "apps/web", "apps/mobile", "packages"];
	const files = roots.flatMap((r) => tracked(r)).filter((f) => CODE.test(f) && !under(path.join(DESKTOP, "plugins"), f));
	const routes = {};
	const writes = new Map();
	for (const oldF of files) {
		const newF = moveMap.get(oldF) ?? oldF;
		let text = fs.readFileSync(oldF, "utf8");
		let out = rewriteText(text, oldF, newF, resolve, moveMap, appImports);
		if (under(path.join(SRC, "routes"), newF) && under(path.join(DESKTOP, "app", "api"), oldF)) {
			const { text: unwrapped, spec } = unwrapRoute(out, oldF);
			out = unwrapped;
			const urlPath = "/" + rel(path.join(DESKTOP, "app"), path.dirname(oldF));
			routes[urlPath] = { module: rel(path.join(SRC, "routes"), newF).replace(/\.ts$/, ""), methods: spec.methods, ...(spec.dynamic ? { dynamic: spec.dynamic } : {}), ...(spec.runtime ? { runtime: spec.runtime } : {}), ...(spec.maxDuration ? { maxDuration: spec.maxDuration } : {}) };
		}
		if (out !== text || newF !== oldF) writes.set(newF, out);
	}
	// git mv (history follows), then write the rewritten contents.
	for (const [from, to] of moves) {
		fs.mkdirSync(path.dirname(to), { recursive: true });
		if (fs.existsSync(to)) git("rm", "-q", "--", rel(REPO, to));
		git("mv", "--", rel(REPO, from), rel(REPO, to));
	}
	for (const [file, text] of writes) fs.writeFileSync(file, text);
	fs.writeFileSync(path.join(SERVER, "scripts", "move-map.json"), JSON.stringify(Object.fromEntries(moves.map(([f, t]) => [rel(REPO, f), rel(REPO, t)])), null, "\t") + "\n");
	// routes.json: the moved desktop routes replace the spike's slices of the same paths.
	const inventory = JSON.parse(fs.readFileSync(path.join(SERVER, "routes.json"), "utf8"));
	const merged = { ...Object.fromEntries(Object.entries(inventory.routes).filter(([p]) => !(p in routes))), ...routes };
	inventory.routes = Object.fromEntries(Object.entries(merged).sort(([a], [b]) => a.localeCompare(b)));
	fs.writeFileSync(path.join(SERVER, "routes.json"), JSON.stringify(inventory, null, "\t") + "\n");
	console.log(`moved ${moves.length} files, rewrote ${writes.size}`);
	console.log(`moved files importing app files (${appImports.length}):`);
	for (const line of [...new Set(appImports)].sort()) console.log(`  ${line}`);
}

/** The recorded move table (written by --apply), for --rewrite after the move. */
function planMovesFromHistory() {
	const file = path.join(SERVER, "scripts", "move-map.json");
	const table = JSON.parse(fs.readFileSync(file, "utf8"));
	// The desktop's app/api route files still exist (generated mounts of the
	// moved handlers): an app file that imports one keeps importing it.
	return Object.entries(table).filter(([from]) => !from.startsWith("apps/desktop/app/api/")).map(([from, to]) => [path.join(REPO, from), path.join(REPO, to)]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
