import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../heavy.sh", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "heavy-"));
const groups = new Set();
after(() => {
	// A failed test can leave a command that waits: without this, the run hangs.
	for (const pid of groups) {
		try {
			process.kill(-pid, "SIGKILL");
		} catch {
			// The group has already ended.
		}
	}
	rmSync(dir, { recursive: true, force: true });
});

/** Start heavy.sh with its own lock file, in its own process group. */
function start(lock, ...command) {
	const env = { ...process.env, ORBITUTOR_HEAVY_LOCK: join(dir, lock) };
	delete env.ORBITUTOR_HEAVY;
	const child = spawn("sh", [SCRIPT, ...command], { env, stdio: "ignore", detached: true });
	groups.add(child.pid);
	const ended = new Promise((resolve) =>
		child.on("exit", (code, signal) => resolve(signal ?? code)),
	);
	return { child, ended };
}
const heavy = (lock, ...command) => start(lock, ...command).ended;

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
	// The shell in the middle keeps the lock, as npm and turbo do.
	assert.equal(await heavy("c", "sh", "-c", 'sh "$1" true; exit $?', "x", SCRIPT), 0);
});

test("no command gives the usage and exit code 2", async () => {
	assert.equal(await heavy("d"), 2);
});

test("a stop of only the script stops the command and opens the lock", { timeout: 20_000 }, async () => {
	const pidFile = join(dir, "pid");
	const { child, ended } = start("e", "node", "-e", `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`);
	while (!existsSync(pidFile) || !readFileSync(pidFile, "utf8")) await delay(20);
	const command = Number(readFileSync(pidFile, "utf8"));
	child.kill("SIGTERM");
	assert.equal(await ended, "SIGTERM");
	await delay(200);
	assert.throws(() => process.kill(command, 0), { code: "ESRCH" });
	assert.equal(await heavy("e", "true"), 0);
});

test("a lock file that cannot be opened gives exit code 73", async () => {
	assert.equal(await heavy(".", "true"), 73);
});

/** The processor time in seconds of all processes in a group. */
function cpuSeconds(group) {
	const rows = execFileSync("ps", ["-A", "-o", "pgid=,time="], { encoding: "utf8" }).trim().split("\n");
	return rows
		.map((row) => row.trim().split(/\s+/))
		.filter(([id]) => Number(id) === group)
		.reduce((sum, [, time]) => sum + time.split(/[:-]/).reduce((total, part) => total * 60 + Number(part), 0), 0);
}

test("a command that waits for the lock uses almost no processor time", { timeout: 20_000 }, async () => {
	const holding = join(dir, "holding");
	const holder = start("f", "sh", "-c", `echo yes > "${holding}"; exec sleep 6`);
	while (!existsSync(holding)) await delay(20);
	const waiter = start("f", "true");
	await delay(4000);
	const used = cpuSeconds(waiter.child.pid);
	assert.equal(waiter.child.exitCode, null, "the second command must still wait");
	assert.ok(used < 0.5, `the wait used ${used} s of processor time in 4 s`);
	assert.equal(await holder.ended, 0);
	assert.equal(await waiter.ended, 0);
});
