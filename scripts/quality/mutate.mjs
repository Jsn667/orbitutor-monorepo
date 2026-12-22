#!/usr/bin/env node
// Mutation testing for a few source files, with StrykerJS. Stryker changes
// the code (a "mutant") and runs the tests; a mutant that no test kills shows
// a test gap. The shared code in packages/core is tested by the workspaces
// that use it, so this script finds the test files that import each source
// file, runs them in their own workspace, and gives that command to Stryker's
// command runner.
//
// Stryker runs in place (a sandbox copy of the monorepo is too large): it
// changes the source files and restores them at the end. Thus start with a
// clean working tree, and run `git status` afterwards.
//
// Usage: npm run quality:mutate -- packages/core/src/srs.ts [more files]

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
/** Workspaces whose tests run with `tsx --test` (Node's test runner). */
const NODE_TEST_WORKSPACES = [
	"apps/desktop",
	"apps/web",
	"packages/server",
	"packages/ui",
	"apps/website",
];

/** The module names under which a test can import `file`. */
export function importNames(file) {
	const stem = file.replace(/\.[cm]?[jt]sx?$/, "");
	const names = [stem.split("/").pop()];
	const core = /^packages\/core\/src\/(.+)$/.exec(stem);
	if (core) names.push(`@orbitutor/core/${core[1]}`);
	const pkg = /^packages\/(server|ui)\/src\/(.+)$/.exec(stem);
	if (pkg) names.push(`@orbitutor/${pkg[1]}/${pkg[2]}`);
	return names;
}

/** True when `text` imports `name` (a package path, or a relative path that ends in it). */
export function importsModule(text, name) {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const spec = name.includes("/") ? escaped : `(?:\\.{1,2}/)(?:[^"'\\s]*/)?${escaped}`;
	return new RegExp(
		`(?:from|import|require\\()\\s*\\(?\\s*["']${spec}(?:\\.[cm]?[jt]sx?)?["']`,
	).test(text);
}

/** The `--import` flags of a workspace's test script (the DOM assert guard and
 *  the workspace's own helper), in order. A mutant must run with the same preloads. */
export function testImports(script) {
	return [...script.matchAll(/--import\s+(\S+)/g)].map((m) => `--import ${m[1]} `).join("");
}

function testHelper(workspace) {
	return testImports(
		JSON.parse(readFileSync(join(ROOT, workspace, "package.json"), "utf8")).scripts?.test ?? "",
	);
}

/** For each workspace, the test files that import one of the source files. */
export function findTests(sources) {
	const byWorkspace = new Map();
	const tests = execFileSync(
		"git",
		["ls-files", ...NODE_TEST_WORKSPACES.map((w) => `${w}/tests`)],
		{ cwd: ROOT, encoding: "utf8" },
	)
		.split("\n")
		.filter((f) => /\.test\.[cm]?tsx?$/.test(f));
	for (const test of tests) {
		const text = readFileSync(join(ROOT, test), "utf8");
		if (!sources.some((s) => importNames(s).some((n) => importsModule(text, n)))) continue;
		const workspace = NODE_TEST_WORKSPACES.find((w) => test.startsWith(`${w}/`));
		if (!byWorkspace.has(workspace)) byWorkspace.set(workspace, []);
		byWorkspace.get(workspace).push(relative(workspace, test));
	}
	return byWorkspace;
}

function main() {
	const sources = process.argv.slice(2).map((f) => relative(ROOT, resolve(f)));
	if (!sources.length) {
		console.error("usage: npm run quality:mutate -- <source file> [more files]");
		process.exit(2);
	}
	const dirty = execFileSync("git", ["status", "--porcelain", "--", ...sources], {
		cwd: ROOT,
		encoding: "utf8",
	}).trim();
	if (dirty) {
		console.error(
			"mutate: commit or stash the changes to these files first. Stryker changes them in place:\n" +
				dirty,
		);
		process.exit(1);
	}
	const byWorkspace = findTests(sources);
	if (!byWorkspace.size) {
		console.error("mutate: no test file imports these files. Write a test first.");
		process.exit(1);
	}
	const parts = [];
	for (const [workspace, files] of byWorkspace) {
		const helper = testHelper(workspace);
		console.log(`mutate: ${workspace}: ${files.length} test files`);
		parts.push(
			`(cd ${workspace} && NODE_ENV=test npx tsx --test --test-reporter=dot ${helper}${files.join(" ")})`,
		);
	}
	const tmp = join(ROOT, ".stryker-tmp");
	mkdirSync(tmp, { recursive: true });
	const config = {
		$schema: "../node_modules/@stryker-mutator/core/schema/stryker-schema.json",
		testRunner: "command",
		commandRunner: { command: parts.join(" && ") },
		mutate: sources,
		inPlace: true,
		concurrency: 1,
		coverageAnalysis: "off",
		timeoutMS: 60000,
		reporters: ["clear-text", "html"],
		htmlReporter: { fileName: join(tmp, `report-${basename(sources[0])}.html`) },
		tempDirName: ".stryker-tmp",
		cleanTempDir: "always",
	};
	const configFile = join(tmp, "stryker.config.json");
	writeFileSync(configFile, JSON.stringify(config, null, "\t"));
	const run = spawnSync("npx", ["stryker", "run", configFile], { cwd: ROOT, stdio: "inherit" });
	const restored = execFileSync("git", ["status", "--porcelain", "--", ...sources], {
		cwd: ROOT,
		encoding: "utf8",
	}).trim();
	if (restored)
		console.error(
			`mutate: WARNING: Stryker did not restore these files. Run \`git checkout -- ${sources.join(" ")}\`.`,
		);
	process.exit(run.status ?? 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
