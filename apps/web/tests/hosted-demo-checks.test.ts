/**
 * WS9: demo-builder browser checks in hosted mode (src/server/hosted/demo-checks.ts).
 *
 * Part 1 mocks puppeteer's launch (no browser): executable, flags, sandbox
 * refusal, isolation options, the concurrency cap, per-user fairness and the
 * timeout. Part 2 runs the real hosted path against a local Chromium (the
 * Playwright build, or ORBITUTOR_TEST_CHROMIUM) and is skipped without one.
 */
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as http from "node:http";
import { createRequire, syncBuiltinESMExports } from "node:module";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import puppeteer from "puppeteer-core";
import "./helpers/hosted-hooks.ts"; // first: the server package hooks (src/server/hosted/hooks.ts)
import { configureRegistryScope } from "@orbitutor/server/agent/registry-scope.ts";
import { realHeadless } from "@orbitutor/server/agent/subagents/headless.ts";
import {
	ChromiumSandboxError,
	DEMO_CHECK_DEFAULTS,
	DemoCheckBusyError,
	DemoCheckTimeoutError,
	FairGate,
	assertSandboxedArgs,
	chromiumLaunchError,
	demoCheckGate,
	demoCheckLimits,
	hostedChromiumArgs,
	hostedChromiumEnv,
	isHostedPageRequestAllowed,
} from "../src/server/hosted/demo-checks.ts";

// ─── A per-user registry scope (as src/server/hosted/tenant.ts installs) ─────

const userStore = new AsyncLocalStorage<string>();
const userState = new Map<string, Map<string | symbol, unknown>>();
configureRegistryScope({
	state<T>(key: string | symbol, create: () => T): T {
		const user = userStore.getStore();
		if (!user) throw new Error("No user context: hosted access requires a signed-in user");
		let states = userState.get(user);
		if (!states) userState.set(user, (states = new Map()));
		if (!states.has(key)) states.set(key, create());
		return states.get(key) as T;
	},
	scoped: () => true,
});
const asUser = <T>(user: string, fn: () => T): T => userStore.run(user, fn);

const ENV_KEYS = [
	"ORBITUTOR_HOSTED",
	"PUPPETEER_EXECUTABLE_PATH",
	"PUPPETEER_DANGEROUS_NO_SANDBOX",
	"CHROME_PATH",
	"ORBITUTOR_DEMO_CHECK_CONCURRENCY",
	"ORBITUTOR_DEMO_CHECK_PER_USER",
	"ORBITUTOR_DEMO_CHECK_TIMEOUT_MS",
	"ORBITUTOR_DEMO_CHECK_QUEUE_TIMEOUT_MS",
	"DATABASE_URL",
] as const;
let savedEnv: Record<string, string | undefined> = {};
beforeEach(() => {
	savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
});
afterEach(() => {
	for (const k of ENV_KEYS) {
		if (savedEnv[k] === undefined) delete process.env[k];
		else process.env[k] = savedEnv[k];
	}
	mock.restoreAll();
	syncBuiltinESMExports();
});

/** An executable file that is not a browser (launch is mocked). */
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ws9-test-"));
const fakeChromium = path.join(scratch, "chromium");
fs.writeFileSync(fakeChromium, "#!/bin/sh\nexit 1\n", { mode: 0o755 });

function hostedEnv(extra: Record<string, string> = {}) {
	process.env.ORBITUTOR_HOSTED = "1";
	process.env.PUPPETEER_EXECUTABLE_PATH = fakeChromium;
	for (const [k, v] of Object.entries(extra)) process.env[k] = v;
}

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => { resolve = done; });
	return { promise, resolve };
}

/** puppeteer.launch replaced by fake browsers; records every launch. */
function launchFixture() {
	const launches: Array<{
		options: Parameters<typeof puppeteer.launch>[0];
		contextOptions: unknown[];
		killed: string[];
		closed: boolean;
		release: () => void;
		loaded: Promise<void>;
	}> = [];
	let holdLoads = false;
	mock.method(childProcess, "spawn", () => { throw new Error("the hosted path must not spawn the browser service"); });
	syncBuiltinESMExports();
	mock.method(puppeteer, "launch", async (options: Parameters<typeof puppeteer.launch>[0]) => {
		const gate = deferred();
		const loaded = deferred();
		let failLoad: (error: Error) => void = () => {};
		const record = { options, contextOptions: [] as unknown[], killed: [] as string[], closed: false, release: gate.resolve, loaded: loaded.promise };
		if (!holdLoads) gate.resolve();
		launches.push(record);
		const page = {
			on() {}, off() {},
			url: () => "about:blank",
			goto: async () => {},
			setRequestInterception: async () => {},
			evaluate: async () => undefined,
			setContent: () => new Promise<void>((resolve, reject) => {
				failLoad = reject;
				loaded.resolve();
				void gate.promise.then(resolve);
			}),
		};
		const context = { newPage: async () => page, on() {}, off() {} };
		return {
			createBrowserContext: async (o: unknown) => { record.contextOptions.push(o); return context; },
			close: async () => { record.closed = true; },
			process: () => ({
				kill: (signal: string) => {
					record.killed.push(signal);
					failLoad(new Error("Target closed"));
					return true;
				},
			}),
		} as unknown as Awaited<ReturnType<typeof puppeteer.launch>>;
	});
	return { launches, holdLoads() { holdLoads = true; } };
}

/** Wait (bounded) until `cond` holds, yielding to the event loop. */
async function until(cond: () => boolean, ms = 2_000) {
	const end = Date.now() + ms;
	while (!cond()) {
		if (Date.now() > end) throw new Error("condition not reached");
		await new Promise((r) => setTimeout(r, 5));
	}
}

// ─── Part 1: pure policy and mocked launches ─────────────────────────────────

describe("hosted demo checks: policy", () => {
	it("allows only in-memory documents", () => {
		for (const url of ["data:text/html,hi", "blob:null/1234", "about:blank", "about:srcdoc"]) assert.equal(isHostedPageRequestAllowed(url), true, url);
		for (const url of [
			"http://169.254.169.254/latest/meta-data/",
			"http://10.0.0.1/",
			"https://example.com/lib.js",
			"http://127.0.0.1:3000/api/chats",
			"ws://example.com/",
			"file:///etc/passwd",
			"chrome://version",
			"about:version",
			"not a url",
		]) assert.equal(isHostedPageRequestAllowed(url), false, url);
	});

	it("refuses every sandbox-disabling flag, also with a value", () => {
		for (const flag of ["--no-sandbox", "--no-sandbox=1", "--disable-setuid-sandbox", "--disable-namespace-sandbox", "--disable-seccomp-filter-sandbox", "--no-zygote", "--single-process", "--remote-debugging-address=0.0.0.0"]) {
			assert.throws(() => assertSandboxedArgs(["--headless=new", flag]), ChromiumSandboxError, flag);
		}
		assert.doesNotThrow(() => assertSandboxedArgs(["--headless=new", "--no-sandboxed-thing-else"]));
	});

	it("builds puppeteer's argv with the isolation flags and without --no-sandbox", async () => {
		const args = await hostedChromiumArgs((o) => puppeteer.defaultArgs(o), "/tmp/profile");
		assert.ok(!args.some((a) => a.includes("no-sandbox")));
		assert.ok(!args.includes("--disable-popup-blocking"), "popups stay blocked");
		for (const flag of ["--headless=new", "--user-data-dir=/tmp/profile", "--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=<-loopback>", "--host-resolver-rules=MAP * ~NOTFOUND", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"]) {
			assert.ok(args.includes(flag), flag);
		}
	});

	it("refuses PUPPETEER_DANGEROUS_NO_SANDBOX instead of passing it on", async () => {
		process.env.PUPPETEER_DANGEROUS_NO_SANDBOX = "true";
		await assert.rejects(hostedChromiumArgs((o) => puppeteer.defaultArgs(o), "/tmp/profile"), /--no-sandbox/);
	});

	it("gives Chromium no server secrets", () => {
		const env = hostedChromiumEnv("/tmp/p", { PATH: "/usr/bin", DATABASE_URL: "postgres://x", ORBITUTOR_KEK_V1: "k", CHROMIUM_FLAGS: "--no-sandbox", TZ: "UTC" });
		assert.deepEqual(env, { PATH: "/usr/bin", HOME: "/tmp/p", TMPDIR: "/tmp/p", LANG: "C.UTF-8", TZ: "UTC" });
	});

	it("reads limits from env with defaults and rejects bad values", () => {
		assert.deepEqual(demoCheckLimits({}), { ...DEMO_CHECK_DEFAULTS });
		assert.deepEqual(demoCheckLimits({ ORBITUTOR_DEMO_CHECK_CONCURRENCY: "4", ORBITUTOR_DEMO_CHECK_TIMEOUT_MS: "5000" }), { ...DEMO_CHECK_DEFAULTS, concurrency: 4, timeoutMs: 5000 });
		for (const bad of ["0", "-1", "1.5", "two"]) assert.throws(() => demoCheckLimits({ ORBITUTOR_DEMO_CHECK_PER_USER: bad }), /ORBITUTOR_DEMO_CHECK_PER_USER/);
	});

	it("turns Chromium's sandbox failure into a clear error", () => {
		const error = chromiumLaunchError(new Error("Failed to launch the browser process!\n[0101/000000.000:FATAL:zygote_host_impl_linux.cc(128)] No usable sandbox! Update your kernel"));
		assert.ok(error instanceof ChromiumSandboxError);
		assert.match(error.message, /sandbox could not start.*never run without the sandbox.*No usable sandbox/s);
		assert.doesNotMatch(chromiumLaunchError(new Error("spawn ENOENT")).message, /sandbox/);
	});
});

describe("hosted demo checks: availability", () => {
	it("hosted uses PUPPETEER_EXECUTABLE_PATH only", () => {
		process.env.ORBITUTOR_HOSTED = "1";
		delete process.env.PUPPETEER_EXECUTABLE_PATH;
		process.env.CHROME_PATH = fakeChromium; // the desktop's Chrome search is not used
		assert.equal(realHeadless.available(), false);
		assert.match(realHeadless.unavailableReason()!, /PUPPETEER_EXECUTABLE_PATH/);
		process.env.PUPPETEER_EXECUTABLE_PATH = path.join(scratch, "missing");
		assert.equal(realHeadless.available(), false);
		process.env.PUPPETEER_EXECUTABLE_PATH = fakeChromium;
		assert.equal(realHeadless.available(), true);
		assert.equal(realHeadless.unavailableReason(), null);
	});

	it("desktop availability ignores PUPPETEER_EXECUTABLE_PATH (unchanged)", () => {
		delete process.env.ORBITUTOR_HOSTED;
		delete process.env.PUPPETEER_EXECUTABLE_PATH;
		const before = [realHeadless.available(), realHeadless.unavailableReason()];
		process.env.PUPPETEER_EXECUTABLE_PATH = path.join(scratch, "missing");
		assert.deepEqual([realHeadless.available(), realHeadless.unavailableReason()], before);
	});

	it("desktop runDemo never takes the hosted launch", async () => {
		delete process.env.ORBITUTOR_HOSTED;
		process.env.PUPPETEER_EXECUTABLE_PATH = fakeChromium;
		const launched: unknown[] = [];
		// Desktop: the browser service is spawned first; fail it so the Chrome
		// fallback runs, and record what that fallback launches.
		mock.method(childProcess, "spawn", () => {
			const proc = Object.assign(new EventEmitter(), { exitCode: null, stdout: new EventEmitter(), stderr: new EventEmitter(), kill() { return true; } });
			setTimeout(() => proc.emit("exit", 1), 0);
			return proc;
		});
		syncBuiltinESMExports();
		mock.method(puppeteer, "launch", async (o: unknown) => { launched.push(o); throw new Error("stop"); });
		await assert.rejects(realHeadless.runDemo("<p>x</p>", { settleMs: 0 }));
		assert.equal(launched.length, 1);
		const options = launched[0] as { executablePath?: string; args: string[]; pipe?: boolean };
		assert.notEqual(options.executablePath, fakeChromium, "desktop does not read PUPPETEER_EXECUTABLE_PATH");
		assert.deepEqual(options.args, ["--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage"], "desktop Chrome fallback flags unchanged");
	});
});

describe("hosted demo checks: launches", () => {
	it("launches the configured executable, sandboxed, with a fresh profile and downloads denied", async () => {
		hostedEnv();
		const fixture = launchFixture();
		const result = await asUser("alice", () => realHeadless.runDemo("<p>ok</p>", { settleMs: 0 }));
		assert.equal(result.ok, true);
		assert.equal(fixture.launches.length, 1);
		const { options, contextOptions, closed } = fixture.launches[0]!;
		assert.equal(options!.executablePath, fakeChromium);
		assert.equal(options!.pipe, undefined, "not a pipe: puppeteer would drop Chromium's stderr");
		assert.equal(options!.ignoreDefaultArgs, true);
		assert.ok(!options!.args!.some((a) => a.includes("no-sandbox")));
		const profile = options!.userDataDir!;
		assert.ok(options!.args!.includes(`--user-data-dir=${profile}`));
		assert.equal(fs.existsSync(profile), false, "the profile is deleted after the check");
		assert.equal(options!.env!.DATABASE_URL, undefined);
		assert.deepEqual(contextOptions, [{ downloadBehavior: { policy: "deny" } }]);
		assert.equal(closed, true);
	});

	it("refuses to launch when a sandbox bypass would be passed", async () => {
		hostedEnv({ PUPPETEER_DANGEROUS_NO_SANDBOX: "true" });
		const fixture = launchFixture();
		await assert.rejects(asUser("alice", () => realHeadless.runDemo("<p>x</p>", { settleMs: 0 })), ChromiumSandboxError);
		assert.equal(fixture.launches.length, 0);
		assert.deepEqual(demoCheckGate().stats(), { active: 0, waiting: 0 });
	});

	it("fails closed without a user context", async () => {
		hostedEnv();
		const fixture = launchFixture();
		await assert.rejects(realHeadless.runDemo("<p>x</p>", { settleMs: 0 }), /No user context/);
		assert.equal(fixture.launches.length, 0);
	});

	it("caps concurrent checks per machine", async () => {
		hostedEnv({ ORBITUTOR_DEMO_CHECK_CONCURRENCY: "2", ORBITUTOR_DEMO_CHECK_PER_USER: "1" });
		const fixture = launchFixture();
		fixture.holdLoads();
		const runs = ["a", "b", "c"].map((u) => asUser(u, () => realHeadless.runDemo(`<p>${u}</p>`, { settleMs: 0 })));
		await until(() => fixture.launches.length === 2);
		await setImmediate();
		assert.equal(fixture.launches.length, 2, "the third check waits for a slot");
		assert.deepEqual(demoCheckGate().stats(), { active: 2, waiting: 1 });
		fixture.launches[0]!.release();
		await until(() => fixture.launches.length === 3);
		for (const l of fixture.launches) l.release();
		assert.ok((await Promise.all(runs)).every((r) => r.ok));
		assert.deepEqual(demoCheckGate().stats(), { active: 0, waiting: 0 });
	});

	it("enforces the per-check timeout and kills the browser", async () => {
		hostedEnv({ ORBITUTOR_DEMO_CHECK_TIMEOUT_MS: "200" });
		const fixture = launchFixture();
		fixture.holdLoads();
		const started = Date.now();
		await assert.rejects(asUser("alice", () => realHeadless.runDemo("<script>while(true){}</script>", { settleMs: 0 })), DemoCheckTimeoutError);
		assert.ok(Date.now() - started < 2_000);
		assert.deepEqual(fixture.launches[0]!.killed.slice(0, 1), ["SIGKILL"]);
		await until(() => demoCheckGate().stats().active === 0);
	});
});

describe("hosted demo checks: sandbox failure", () => {
	it("fails with a clear error when the browser cannot start its sandbox", async () => {
		const noSandbox = path.join(scratch, "no-sandbox-chromium");
		fs.writeFileSync(noSandbox, "#!/bin/sh\necho '[0101/000000.000:FATAL:zygote_host_impl_linux.cc(128)] No usable sandbox! Update your kernel' >&2\nexit 1\n", { mode: 0o755 });
		hostedEnv({ PUPPETEER_EXECUTABLE_PATH: noSandbox });
		await assert.rejects(asUser("alice", () => realHeadless.runDemo("<p>x</p>", { settleMs: 0 })), (error: Error) => {
			assert.ok(error instanceof ChromiumSandboxError, error.message);
			assert.match(error.message, /never run without the sandbox/);
			return true;
		});
	});
});

describe("hosted demo checks: fair gate", () => {
	const limits = { concurrency: 2, perUser: 1, queueTimeoutMs: 1_000 };

	it("one user cannot take every slot, and freed slots go round-robin", async () => {
		const gate = new FairGate();
		const [a, b, c] = [{}, {}, {}];
		const order: string[] = [];
		const take = (tenant: object, name: string) => gate.acquire(tenant, limits).then((release) => { order.push(name); return release; });
		const a1 = take(a, "a1"), a2 = take(a, "a2"), a3 = take(a, "a3");
		const b1 = take(b, "b1"), c1 = take(c, "c1");
		await setImmediate();
		assert.deepEqual(order, ["a1", "b1"], "a's second check waits although a slot was free for it");
		(await a1)();
		await setImmediate();
		assert.deepEqual(order, ["a1", "b1", "c1"], "c, which waited behind a, goes before a's second");
		(await b1)();
		await setImmediate();
		assert.deepEqual(order, ["a1", "b1", "c1", "a2"]);
		(await c1)();
		(await a2)();
		(await a3)();
		assert.deepEqual(gate.stats(), { active: 0, waiting: 0 });
	});

	it("gives up after the queue timeout", async () => {
		const gate = new FairGate();
		const release = await gate.acquire({}, { ...limits, concurrency: 1 });
		await assert.rejects(gate.acquire({}, { ...limits, concurrency: 1, queueTimeoutMs: 50 }), DemoCheckBusyError);
		assert.deepEqual(gate.stats(), { active: 1, waiting: 0 });
		release();
		release(); // idempotent
		assert.deepEqual(gate.stats(), { active: 0, waiting: 0 });
	});
});

// ─── Part 2: the real hosted path against a local Chromium ──────────────────

function localChromium(): string | null {
	const fromEnv = process.env.ORBITUTOR_TEST_CHROMIUM;
	if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
	try {
		const p = (createRequire(import.meta.url)("playwright-core") as { chromium: { executablePath(): string } }).chromium.executablePath();
		return fs.existsSync(p) ? p : null;
	} catch {
		return null;
	}
}
const chromium = localChromium();
const skip = chromium ? false : "no local Chromium (set ORBITUTOR_TEST_CHROMIUM or install Playwright's Chromium)";

/** A loopback HTTP + raw TCP listener that counts every connection. */
async function tripwire() {
	let connections = 0;
	const server = http.createServer((_, res) => res.end("reached"));
	server.on("connection", () => { connections++; });
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const port = (server.address() as net.AddressInfo).port;
	return { port, connections: () => connections, close: () => new Promise<void>((r) => server.close(() => r())) };
}

// Chromium launches take ~15 s each when the whole suite runs in parallel.
describe("hosted demo checks: real Chromium", { skip, timeout: 300_000 }, () => {
	beforeEach(() => hostedEnv({ PUPPETEER_EXECUTABLE_PATH: chromium ?? "" }));

	it("runs a clean demo with the configured executable", async () => {
		const result = await asUser("alice", () => realHeadless.runDemo(
			"<!doctype html><canvas id=c></canvas><script>window.ready = !!document.getElementById('c').getContext('2d')</script>",
			{ settleMs: 100, probe: "window.ready" },
		));
		assert.deepEqual(result, { consoleErrors: [], pageErrors: [], failedRequests: [], probeResult: true, ok: true });
	});

	it("blocks the metadata service, private ranges, the internet and this machine", async () => {
		const wire = await tripwire();
		try {
			const targets = ["http://169.254.169.254/latest/meta-data/", "http://10.0.0.1/", "https://example.com/", `http://127.0.0.1:${wire.port}/`];
			const html = `<!doctype html><script>
				window.results = {};
				Promise.all(${JSON.stringify(targets)}.map(u => fetch(u).then(() => results[u] = "reached", e => results[u] = "blocked")))
					.then(() => window.done = true);
			</script>`;
			const result = await asUser("alice", () => realHeadless.runDemo(html, { settleMs: 500, probe: "window.done && window.results" }));
			assert.deepEqual(result.probeResult, Object.fromEntries(targets.map((u) => [u, "blocked"])));
			for (const u of targets) assert.ok(result.failedRequests.some((f) => f.startsWith(u)), `failed request recorded: ${u}`);
			assert.equal(result.ok, false);
			assert.equal(wire.connections(), 0, "nothing reached the loopback listener");
		} finally { await wire.close(); }
	});

	it("blocks requests the interception does not see (WebSocket, popup, worker)", async () => {
		const wire = await tripwire();
		try {
			const target = `127.0.0.1:${wire.port}`;
			const worker = `fetch("http://${target}/worker").catch(() => {})`;
			const html = `<!doctype html><script>
				try { new WebSocket("ws://${target}/ws"); } catch {}
				window.open("http://${target}/popup");
				new Worker(URL.createObjectURL(new Blob([${JSON.stringify(worker)}], { type: "text/javascript" })));
				const img = new Image(); img.src = "http://${target}/img.png";
			</script>`;
			await asUser("alice", () => realHeadless.runDemo(html, { settleMs: 1_000 }));
			assert.equal(wire.connections(), 0, "nothing reached the loopback listener");
		} finally { await wire.close(); }
	});

	it("stops an endless loop at the timeout and frees the slot", async () => {
		process.env.ORBITUTOR_DEMO_CHECK_TIMEOUT_MS = "4000";
		const started = Date.now();
		await assert.rejects(asUser("alice", () => realHeadless.runDemo("<script>while (true) {}</script>", { settleMs: 0 })), DemoCheckTimeoutError);
		assert.ok(Date.now() - started < 15_000, "the deadline does not wait for the launch");
		await until(() => demoCheckGate().stats().active === 0, 10_000);
		// The machine is usable again.
		delete process.env.ORBITUTOR_DEMO_CHECK_TIMEOUT_MS;
		assert.equal((await asUser("alice", () => realHeadless.runDemo("<p>after</p>", { settleMs: 0 }))).ok, true);
	});

});
