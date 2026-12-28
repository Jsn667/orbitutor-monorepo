/**
 * The demo builder's browser with the package default (the desktop's
 * `desktopDemoBrowser`): the Electron browser service, then a system Chrome,
 * never PUPPETEER_EXECUTABLE_PATH (the web app's sandboxed Chromium, its own
 * hook). Moved from the web app's demo-check tests when its hooks became
 * unconditional.
 */
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it, mock } from "node:test";
import puppeteer from "puppeteer-core";
import { realHeadless } from "#server/agent/subagents/headless.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "demo-browser-default-"));
const fakeChromium = path.join(scratch, "chromium");
fs.writeFileSync(fakeChromium, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
const saved = process.env.PUPPETEER_EXECUTABLE_PATH;
afterEach(() => {
	if (saved === undefined) delete process.env.PUPPETEER_EXECUTABLE_PATH;
	else process.env.PUPPETEER_EXECUTABLE_PATH = saved;
	mock.restoreAll();
	syncBuiltinESMExports();
});

describe("desktop demo browser (the default)", () => {
	it("availability ignores PUPPETEER_EXECUTABLE_PATH", () => {
		delete process.env.PUPPETEER_EXECUTABLE_PATH;
		const before = [realHeadless.available(), realHeadless.unavailableReason()];
		process.env.PUPPETEER_EXECUTABLE_PATH = path.join(scratch, "missing");
		assert.deepEqual([realHeadless.available(), realHeadless.unavailableReason()], before);
	});

	it("runDemo never takes the web app's launch", async () => {
		process.env.PUPPETEER_EXECUTABLE_PATH = fakeChromium;
		const launched: unknown[] = [];
		// The browser service is spawned first; fail it so the Chrome fallback
		// runs, and record what that fallback launches.
		mock.method(childProcess, "spawn", () => {
			const proc = Object.assign(new EventEmitter(), { exitCode: null, stdout: new EventEmitter(), stderr: new EventEmitter(), kill() { return true; } });
			setTimeout(() => proc.emit("exit", 1), 0);
			return proc;
		});
		syncBuiltinESMExports();
		mock.method(puppeteer, "launch", async (o: unknown) => { launched.push(o); throw new Error("stop"); });
		await assert.rejects(realHeadless.runDemo("<p>x</p>", { settleMs: 0 }));
		assert.equal(launched.length, 1);
		const options = launched[0] as { executablePath?: string; args: string[] };
		assert.notEqual(options.executablePath, fakeChromium, "the desktop does not read PUPPETEER_EXECUTABLE_PATH");
		assert.deepEqual(options.args, ["--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage", "--webrtc-ip-handling-policy=disable_non_proxied_udp"], "desktop Chrome fallback flags");
	});
});
