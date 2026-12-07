import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { INSTALL, setupPlugins } from "../../../packages/server/scripts/setup-plugins.mjs";

async function fixture(run: (root: string, plugin: (id: string, sdk?: boolean, lock?: boolean) => void) => Promise<void>) {
	const root = mkdtempSync(path.join(tmpdir(), "lh-plugin-setup-"));
	mkdirSync(path.join(root, "plugins"));
	try {
		await run(root, (id, sdk = false, lock = true) => {
			const directory = path.join(root, "plugins", id);
			mkdirSync(directory, { recursive: true });
			writeFileSync(path.join(directory, "package.json"), JSON.stringify({ scripts: sdk ? { sdk: "generate-types" } : {} }));
			if (lock) writeFileSync(path.join(directory, "package-lock.json"), "{}");
		});
	} finally { rmSync(root, { recursive: true, force: true }); }
}

test("plugin setup generates SDKs before locked installs, starting packages in source order", async () => {
	await fixture(async (root, plugin) => {
		plugin("z-types", true); plugin("a-javascript");
		mkdirSync(path.join(root, "plugins", "not-a-package"));
		mkdirSync(path.join(root, "data", "plugins", "learner-installation"), { recursive: true });
		const calls: { args: string[]; cwd: string }[] = [];
		await setupPlugins(root, { run: async (args: string[], cwd: string) => { calls.push({ args, cwd }); } });
		assert.deepEqual(calls, [
			{ args: INSTALL, cwd: path.join(root, "plugins", "a-javascript") },
			{ args: ["run", "sdk"], cwd: path.join(root, "plugins", "z-types") },
			{ args: INSTALL, cwd: path.join(root, "plugins", "z-types") },
		]);
		assert.equal(INSTALL[0], "ci", "the locked install stays npm ci");
		assert.ok(calls.every(call => !call.args.some(arg => ["build", "install", "test"].includes(arg))), "Setup never builds, copies, enables or runs plugins");
	});
});

test("plugins with the same SDK script share one generation and get a copy before their installs", async () => {
	await fixture(async (root, plugin) => {
		plugin("a-types", true); plugin("b-types", true); plugin("c-types", true);
		const calls: string[] = [];
		await setupPlugins(root, {
			run: async (args: string[], cwd: string) => { calls.push(`${args.join(" ")} ${path.basename(cwd)}`); },
			copy: (from: string, to: string) => { calls.push(`copy ${path.basename(from)} ${path.basename(to)}`); },
		});
		assert.deepEqual(calls.filter(c => c.startsWith("run sdk")), ["run sdk a-types"]);
		for (const id of ["b-types", "c-types"]) {
			assert.ok(calls.indexOf(`copy a-types ${id}`) >= 0 && calls.indexOf(`copy a-types ${id}`) < calls.indexOf(`${INSTALL.join(" ")} ${id}`), `${id}: SDK copy before install`);
		}
	});
});

test("plugin setup refuses missing lockfiles before starting any installs", async () => {
	await fixture(async (root, plugin) => {
		plugin("a-valid", true); plugin("z-unlocked", false, false);
		const calls: unknown[] = [];
		await assert.rejects(setupPlugins(root, { run: async (...args: unknown[]) => { calls.push(args); } }), /z-unlocked.*package-lock\.json/);
		assert.deepEqual(calls, []);
	});
});

test("plugin setup fails at a failed SDK generation without installing that package", async () => {
	await fixture(async (root, plugin) => {
		plugin("a-types", true); plugin("z-later");
		const calls: { args: string[]; plugin: string }[] = [];
		await assert.rejects(setupPlugins(root, { run: async (args: string[], cwd: string) => {
			calls.push({ args, plugin: path.basename(cwd) });
			if (args[0] === "run") throw new Error("SDK failed");
		} }), /SDK failed/);
		assert.deepEqual(calls.filter(call => call.plugin === "a-types"), [{ args: ["run", "sdk"], plugin: "a-types" }]);
	});
});

test("plugin setup fails at a failed locked install", async () => {
	await fixture(async (root, plugin) => {
		plugin("a-first"); plugin("z-later");
		await assert.rejects(setupPlugins(root, { run: async (_args: string[], cwd: string) => {
			if (path.basename(cwd) === "a-first") throw new Error("Locked install failed");
		} }), /Locked install failed/);
	});
});

test("contributor and CI entry points prepare plugins before typechecking or building", () => {
	const root = path.resolve(import.meta.dirname, "..");
	const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
	assert.equal(pkg.scripts["plugins:setup"], "npm run plugins:setup -w @orbitutor/server");
	for (const workflow of ["ci.yml", "release.yml"]) {
		const source = readFileSync(path.join(root, ".github", "workflows", workflow), "utf8");
		for (const section of source.split("- run: npm ci").slice(1)) {
			const gate = /- run: npm run (typecheck|build)/.exec(section);
			if (!gate) continue;
			const setup = section.indexOf("- run: npm run plugins:setup");
			assert.ok(setup >= 0 && setup < gate.index, `${workflow}: clean-checkout gates require plugin setup first`);
		}
	}
	assert.match(readFileSync(path.join(root, "docs", "development.md"), "utf8"), /npm run plugins:setup/);
});
