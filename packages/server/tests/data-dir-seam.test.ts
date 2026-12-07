/**
 * The LH_DATA_DIR seam (Electron contract, 2026-09-17): when set, every
 * mutable record relocates under it; when unset, the app's data folder
 * (configureAppPaths, app-paths.ts). The desktop shell's whole data story
 * rests on this, so pin both directions.
 *
 * The seam is evaluated at MODULE LOAD, so the "set" case must set the env
 * BEFORE the first import of config.ts in this process (dynamic import,
 * below) and the "unset" case needs a fresh child process.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
// tsx is hoisted to the monorepo root, so resolve it instead of assuming REPO_ROOT/node_modules.
const TSX_LOADER = path.join(path.dirname(createRequire(import.meta.url).resolve("tsx/package.json")), "dist", "loader.mjs");

describe("LH_DATA_DIR seam", () => {
	it("relocates data/chats/graph under LH_DATA_DIR, keeps prompts ROOT-anchored", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-seam-"));
		process.env.LH_DATA_DIR = dir;
		try {
			const { PATHS, ROOT } = await import("#server/config.ts");
			assert.equal(PATHS.data, dir, "PATHS.data resolves the env value (resolved absolute)");
			assert.equal(PATHS.chats, path.join(dir, "chats"));
			assert.equal(PATHS.graph, path.join(dir, "graph"));
			assert.equal(
				PATHS.teacherPrompt,
				path.join(ROOT, "src", "agent", "system-prompt.md"),
				"read-only prompt assets stay bundle-anchored on purpose",
			);
		} finally {
			delete process.env.LH_DATA_DIR;
		}
	});

	it("unset = the app's data folder (configureAppPaths; fresh child process, no env)", () => {
		const app = fs.mkdtempSync(path.join(os.tmpdir(), "lh-seam-app-"));
		const paths = { appRoot: app, dataDir: path.join(app, "data"), authFile: path.join(app, "auth.json") };
		const out = execFileSync(
			process.execPath,
			["--import", TSX_LOADER, "--eval", `const { configureAppPaths } = await import(${JSON.stringify(path.join(REPO_ROOT, "src", "app-paths.ts"))}); configureAppPaths(${JSON.stringify(paths)}); const m = await import(${JSON.stringify(path.join(REPO_ROOT, "src", "config.ts"))}); console.log(JSON.stringify({ data: m.PATHS.data, chats: m.PATHS.chats, auth: m.AUTH_FILE }));`],
			{ cwd: REPO_ROOT, encoding: "utf-8", env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" } },
		);
		const parsed = JSON.parse(out) as { data: string; chats: string | null; auth: string };
		assert.equal(parsed.data, paths.dataDir);
		assert.equal(parsed.chats, path.join(paths.dataDir, "chats"));
		assert.equal(parsed.auth, paths.authFile);
	});

	it("unset and no app paths (no app boot, e.g. Next's build workers): the working directory's data/", () => {
		const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "lh-seam-cwd-"));
		const out = execFileSync(
			process.execPath,
			["--import", TSX_LOADER, "--eval", `const m = await import(${JSON.stringify(path.join(REPO_ROOT, "src", "config.ts"))}); console.log(JSON.stringify({ data: m.PATHS.data, auth: m.AUTH_FILE }));`],
			{ cwd, encoding: "utf-8", env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" } },
		);
		const real = fs.realpathSync(cwd);
		const parsed = JSON.parse(out) as { data: string; auth: string };
		assert.equal(fs.realpathSync(path.dirname(parsed.data)), real);
		assert.equal(path.basename(parsed.data), "data");
		assert.equal(path.basename(parsed.auth), "auth.json");
	});
});
