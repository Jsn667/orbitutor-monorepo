import assert from "node:assert/strict";
import * as fs from "node:fs";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

// The desktop's entry points that prepare the plugins (the scripts themselves
// are tested in @orbitutor/server: core-plugin-build, plugin-setup).

test("all supported development/build entry points stage core packages", () => {
	const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
	assert.equal(pkg.scripts["plugins:build-core"], "npm run plugins:build-core -w @orbitutor/server");
	assert.equal(pkg.scripts["plugins:build-authoring"], "node scripts/build-plugin-authoring.mjs");
	for (const command of ["dev", "build"]) assert.match(pkg.scripts[command], /npm run plugins:build-core && npm run plugins:build-authoring && next /);
	assert.match(pkg.scripts["desktop:dev"], /npm run dev/); assert.match(pkg.scripts["desktop:dist"], /npm run build/);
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
