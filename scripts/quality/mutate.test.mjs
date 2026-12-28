import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TOKEN = "0123456789abcdef0123456789abcdef";

let home;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "mutate-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("quality:mutate", () => {
	const mutate = (...args) =>
		spawnSync(process.execPath, ["scripts/quality/mutate.mjs", ...args], {
			cwd: ROOT,
			encoding: "utf8",
			env: { ...process.env, PATH: `${home}:/bin` },
		});

	it("gives a clear message when mutate-changed is not installed", () => {
		const { status, stderr } = mutate();
		assert.equal(status, 1);
		assert.match(stderr, /`mutate-changed` is not installed/);
	});

	it("starts mutate-changed with the arguments and passes its exit code on", () => {
		const command = join(home, "mutate-changed");
		writeFileSync(command, '#!/bin/sh\necho "args: $*"\nexit 20\n');
		chmodSync(command, 0o755);
		const { status, stdout } = mutate("--help");
		assert.equal(stdout, "args: --help\n");
		assert.equal(status, 20);
	});
});

describe("the StrykerJS config", () => {
	const load = (token) =>
		spawnSync(
			process.execPath,
			["-e", 'import("./stryker.config.mjs").then((m) => console.log(m.default.testRunner))'],
			{
				cwd: ROOT,
				encoding: "utf8",
				env: { ...process.env, HOME: home, MUTATE_CHANGED_TOKEN: token },
			},
		);

	it("refuses a start without mutate-changed", () => {
		for (const token of ["", TOKEN]) {
			const { status, stderr } = load(token);
			assert.notEqual(status, 0);
			assert.match(stderr, /Run `mutate-changed`/);
		}
	});

	it("gives the options for one start with the token of mutate-changed", () => {
		const tokens = join(home, "Library/Caches/mutate-changed/tokens");
		mkdirSync(tokens, { recursive: true });
		writeFileSync(join(tokens, TOKEN), ROOT);
		assert.equal(load(TOKEN).stdout, "command\n");
		assert.notEqual(load(TOKEN).status, 0);
	});
});
