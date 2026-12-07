/**
 * The web app's hook installer (server/hooks.ts) must run before any server
 * package module with import-time effects loads: stores.ts syncs the custom
 * endpoint and keys.ts reflects saved keys into process.env when they load,
 * config.ts reads the app's folders, unless the installed hooks say
 * otherwise. The registry scope no longer throws when it is unconfigured, so
 * nothing may serve a request before the hooks are in. instrumentation.ts
 * imports hooks.ts first, so hooks.ts's own static import graph must not
 * reach those modules.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const WEB = path.resolve(import.meta.dirname, "..");
const SERVER_SRC = path.resolve(WEB, "../../packages/server/src");

/** Modules whose import runs boot steps that read the hooks. */
const IMPORT_TIME_EFFECTS = ["server/stores.ts", "server/keys.ts", "server/index.ts", "server/plugins.ts", "server/jobs.ts", "server/chat-handler.ts"].map((file) => path.join(SERVER_SRC, file));

/** Runtime (non-type) static import and re-export specifiers of `file`. */
function staticImports(file: string): string[] {
	const source = fs.readFileSync(file, "utf8");
	const out: string[] = [];
	for (const match of source.matchAll(/(?:^|\n)\s*(import|export)\s+(type\s+)?([^;]*?)\s*from\s+"([^"]+)"/g)) {
		if (match[2]) continue;
		out.push(match[4]!);
	}
	for (const match of source.matchAll(/(?:^|\n)\s*import\s+"([^"]+)"/g)) out.push(match[1]!);
	return out;
}

function resolve(from: string, specifier: string): string | null {
	if (specifier.startsWith(".")) return path.resolve(path.dirname(from), specifier);
	if (specifier.startsWith("@orbitutor/server/")) return path.join(SERVER_SRC, specifier.slice("@orbitutor/server/".length));
	if (specifier.startsWith("#server/")) return path.join(SERVER_SRC, specifier.slice("#server/".length));
	return null; // node builtins, npm packages, @orbitutor/core (pure)
}

function graph(entry: string): Set<string> {
	const seen = new Set<string>();
	const queue = [entry];
	while (queue.length) {
		const file = queue.pop()!;
		if (seen.has(file) || !/\.(ts|tsx|mts)$/.test(file) || !fs.existsSync(file)) continue;
		seen.add(file);
		for (const specifier of staticImports(file)) {
			const target = resolve(file, specifier);
			if (target) queue.push(target);
		}
	}
	return seen;
}

describe("the web app's hooks (server/hooks.ts)", () => {
	it("load no server package module with import-time effects", () => {
		const reached = graph(path.join(WEB, "server/hooks.ts"));
		assert.ok(reached.has(path.join(SERVER_SRC, "server/active-stores.ts")), "the walk follows package imports");
		for (const file of IMPORT_TIME_EFFECTS) assert.equal(reached.has(file), false, path.relative(SERVER_SRC, file));
	});

	it("the app's identity and folders load no module that reads them (config.ts)", () => {
		const reached = graph(path.join(WEB, "server/app.ts"));
		assert.equal(reached.has(path.join(SERVER_SRC, "app-paths.ts")), true, "the walk follows package imports");
		for (const file of ["config.ts", ...IMPORT_TIME_EFFECTS]) assert.equal(reached.has(path.join(SERVER_SRC, file)), false, file);
	});

	it("are installed by instrumentation.ts, right after the app's identity and folders, before anything else loads", () => {
		const source = fs.readFileSync(path.join(WEB, "instrumentation.ts"), "utf8");
		const body = source.slice(source.indexOf("export async function register"));
		const imports = [...body.matchAll(/await import\("([^"]+)"\)/g)].map((match) => match[1]);
		assert.deepEqual(imports.slice(0, 2), ["./server/app.ts", "./server/hooks.ts"], "app.ts, then hooks.ts, are the first modules register() loads");
		assert.ok(body.indexOf("installWebApp()") < body.indexOf(`import("${imports[1]}")`), "the app's folders are installed before hooks.ts loads");
		assert.ok(body.indexOf("installHostedHooks()") < body.indexOf(`import("${imports[2]}")`), "the hooks are installed before the next import");
		assert.equal(/^\s*import\s(?!type)/m.test(source.slice(0, source.indexOf("export async function register"))), false, "no static import runs before register()");
	});
});
