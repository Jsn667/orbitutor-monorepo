import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../heavy.sh", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "heavy-"));
after(() => rmSync(dir, { recursive: true, force: true }));

/** Run heavy.sh with its own lock file. Resolves with the exit code. */
function heavy(lock, ...command) {
	const env = { ...process.env, ORBITUTOR_HEAVY_LOCK: join(dir, lock) };
	delete env.ORBITUTOR_HEAVY;
	const child = spawn("sh", [SCRIPT, ...command], { env, stdio: "ignore" });
	return new Promise((resolve) => child.on("exit", (code) => resolve(code)));
}

test("two heavy commands do not overlap", async () => {
	const log = join(dir, "order");
	const job = `echo start >> "${log}"; sleep 0.4; echo end >> "${log}"`;
	await Promise.all([1, 2, 3].map(() => heavy("a", "sh", "-c", job)));
	assert.equal(readFileSync(log, "utf8"), "start\nend\n".repeat(3));
});

test("the exit code and the arguments of the command pass through", async () => {
	assert.equal(await heavy("b", "sh", "-c", 'test "$1" = "two words" && exit 7', "x", "two words"), 7);
});

test("a heavy command inside a heavy command does not wait for itself", { timeout: 10_000 }, async () => {
	assert.equal(await heavy("c", "sh", SCRIPT, "true"), 0);
});

test("no command gives the usage and exit code 2", async () => {
	assert.equal(await heavy("d"), 2);
});
