/**
 * Shared static files (docs/web-app/RESTRUCTURE.md): packages/ui/public is the
 * one source; every app copies it into its own public/ before `next dev` and
 * `next build` (scripts/sync-public.mjs) and git-ignores the copies. These
 * tests fail when an app's copies drift, when an app stops running the copy,
 * or when an app tracks its own copy of a shared file again.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { drift, managedEntries, sharedFiles, sync } from "../scripts/sync-public.mjs";

const REPO = path.resolve(import.meta.dirname, "../../..");
const SYNC = "node ../../packages/ui/scripts/sync-public.mjs .";
/** Each app that serves the shared UI, with the scripts that start or build it. */
const APPS: Record<string, string[]> = {
	"apps/desktop": ["dev", "build", "dev:hosted"],
	"apps/web": ["dev", "build", "build:e2e"],
};

describe("shared public files", () => {
	it("packages/ui/public has the files the UI loads by URL", () => {
		const files = sharedFiles();
		for (const file of ["fonts/cmunbx.ttf", "plugin-loader.js", "worklets/pcm-capture.js", "siwc/chatgpt-logo-white.svg"]) assert.ok(files.includes(file), file);
	});

	for (const [app, scripts] of Object.entries(APPS)) {
		describe(app, () => {
			const dir = path.join(REPO, app);
			it("copies the shared files before every dev server and build", () => {
				const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as { scripts: Record<string, string> };
				for (const name of scripts) assert.ok(pkg.scripts[name]?.startsWith(`${SYNC} && `), `${app} script "${name}" runs the copy first`);
				assert.equal(pkg.scripts["public:check"], `${SYNC} --check`);
			});

			it("git-ignores the copies and tracks none of them", () => {
				const ignore = fs.readFileSync(path.join(dir, ".gitignore"), "utf8").split("\n");
				for (const entry of managedEntries()) {
					const rule = fs.statSync(path.join(REPO, "packages/ui/public", entry)).isDirectory() ? `/public/${entry}/` : `/public/${entry}`;
					assert.ok(ignore.includes(rule), `${app}/.gitignore lists ${rule}`);
				}
				const tracked = execFileSync("git", ["ls-files", "--", ...managedEntries().map((entry) => `${app}/public/${entry}`)], { cwd: REPO, encoding: "utf8" }).trim();
				assert.equal(tracked, "", "no app tracks a shared static file");
			});

			it("has no stale or changed copy (missing copies appear at the next dev/build)", () => {
				const problems = drift(dir).filter((problem: string) => !problem.startsWith("missing "));
				assert.deepEqual(problems, [], `run: npm run public:sync -w ${JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).name}`);
			});
		});
	}

	it("sync makes exact copies, and the check catches a changed, missing or stale copy", () => {
		const app = fs.mkdtempSync(path.join(os.tmpdir(), "ui-public-"));
		try {
			assert.equal(drift(app).length, sharedFiles().length, "an empty app misses every file");
			sync(app);
			assert.deepEqual(drift(app), []);
			for (const file of sharedFiles()) assert.ok(fs.readFileSync(path.join(app, "public", file)).equals(fs.readFileSync(path.join(REPO, "packages/ui/public", file))), file);
			fs.writeFileSync(path.join(app, "public/plugin-loader.js"), "// edited copy\n");
			fs.rmSync(path.join(app, "public/fonts/OFL.txt"));
			fs.writeFileSync(path.join(app, "public/worklets/old.js"), "");
			assert.deepEqual(drift(app).sort(), ["changed plugin-loader.js", "missing fonts/OFL.txt", "stale worklets/old.js"]);
			sync(app);
			assert.deepEqual(drift(app), []);
			assert.equal(fs.existsSync(path.join(app, "public/worklets/old.js")), false);
		} finally {
			fs.rmSync(app, { recursive: true, force: true });
		}
	});
});
