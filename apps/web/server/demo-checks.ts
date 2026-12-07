import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { Browser, Page, Target } from "puppeteer-core";
import { registryState } from "@orbitutor/server/agent/registry-scope.ts";
import { desktopDemoBrowser, runDemoOnPage, type DemoBrowser } from "@orbitutor/server/agent/subagents/headless.ts";
import { hostedCapabilityOn } from "./capabilities.ts";
import { isHosted } from "./mode.ts";

/**
 * The hosted (web app) path of the demo-builder browser checks (WS9,
 * docs/web-app/PLAN.md), installed as the server package's demo browser
 * (`configureDemoBrowser` in headless.ts, packages/server/HOOKS.md) by
 * hooks.ts. Only used when ORBITUTOR_HOSTED=1; the desktop never reaches it.
 *
 * - Browser: the Chromium at PUPPETEER_EXECUTABLE_PATH (the image installs
 *   Debian's package). Never the Electron browser service, CHROME_PATH or a
 *   system Chrome search.
 * - Sandbox: Chromium's own Linux sandbox is required. Sandbox-disabling
 *   flags (`--no-sandbox` and friends) are refused before launch, also when
 *   puppeteer's PUPPETEER_DANGEROUS_NO_SANDBOX would add one. When the
 *   sandbox cannot start, Chromium exits and the check fails with a clear
 *   error; there is no fallback. What the machine needs for the sandbox is
 *   in Dockerfile.hosted (Chromium section).
 * - One check = one fresh Chromium with a new temporary profile (deleted
 *   afterwards), one incognito browser context with downloads denied, and
 *   one page. DevTools listens on a random loopback port, which the page
 *   itself cannot reach (see Network). Not a pipe: in pipe mode puppeteer
 *   drops Chromium's stderr, which carries the sandbox failure.
 * - Network: the page's requests are intercepted and only `data:`, `blob:`,
 *   `about:blank` and `about:srcdoc` pass (a demo is one in-memory document;
 *   no scratch file is served to it). Requests the interception does not
 *   see (WebSockets, workers, popups) go to a proxy that does not exist, DNS
 *   resolves nothing, and WebRTC may not send UDP outside a proxy. New
 *   windows are blocked by Chromium's popup blocker and closed if they open.
 * - Limits: a per-machine cap on concurrent checks, a per-user cap with
 *   round-robin hand-out between users, a queue wait limit and a per-check
 *   timeout (env below). The timeout kills the browser.
 */

// ─── Configuration ───────────────────────────────────────────────────────────

export const DEMO_CHECK_ENV = {
	/** Concurrent checks (= Chromium instances) on this machine. */
	concurrency: "ORBITUTOR_DEMO_CHECK_CONCURRENCY",
	/** Concurrent checks of one user on this machine. */
	perUser: "ORBITUTOR_DEMO_CHECK_PER_USER",
	/** Launch-to-close limit of one check, in milliseconds. */
	timeoutMs: "ORBITUTOR_DEMO_CHECK_TIMEOUT_MS",
	/** How long a check may wait for a free slot, in milliseconds. */
	queueTimeoutMs: "ORBITUTOR_DEMO_CHECK_QUEUE_TIMEOUT_MS",
} as const;

/** Defaults when the variables are unset (provisional, see the WS9 report). */
export const DEMO_CHECK_DEFAULTS = {
	concurrency: 2,
	perUser: 1,
	timeoutMs: 60_000,
	queueTimeoutMs: 120_000,
} as const;

export type DemoCheckLimits = { -readonly [K in keyof typeof DEMO_CHECK_DEFAULTS]: number };

/** The limits from the environment. A set but invalid value throws. */
export function demoCheckLimits(env: Record<string, string | undefined> = process.env): DemoCheckLimits {
	const read = (key: keyof DemoCheckLimits): number => {
		const name = DEMO_CHECK_ENV[key];
		const raw = env[name];
		if (raw === undefined || raw.trim() === "") return DEMO_CHECK_DEFAULTS[key];
		const value = Number(raw);
		if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a positive integer (got "${raw}")`);
		return value;
	};
	return {
		concurrency: read("concurrency"),
		perUser: read("perUser"),
		timeoutMs: read("timeoutMs"),
		queueTimeoutMs: read("queueTimeoutMs"),
	};
}

/** PUPPETEER_EXECUTABLE_PATH when it names an executable file, else null. */
export function hostedChromiumPath(env: Record<string, string | undefined> = process.env): string | null {
	const p = env.PUPPETEER_EXECUTABLE_PATH;
	if (!p) return null;
	try {
		if (!fs.statSync(p).isFile()) return null;
		fs.accessSync(p, fs.constants.X_OK);
		return p;
	} catch {
		return null;
	}
}

/** Why hosted demo checks cannot run, or null. Cheap: nothing is launched. */
export function hostedUnavailableReason(): string | null {
	if (!hostedCapabilityOn("demoBrowserChecks")) return "Demo browser checks are not available in the web app.";
	if (!hostedChromiumPath()) {
		return "No render engine available: PUPPETEER_EXECUTABLE_PATH must name the server's Chromium executable. " +
			"(Verification is mandatory — demos are never delivered untested.)";
	}
	return null;
}

// ─── Chromium flags ──────────────────────────────────────────────────────────

/** Flags that switch off part of Chromium's sandbox or open a way around the
 * isolation. Refused in any form (`--flag` or `--flag=value`). */
export const FORBIDDEN_CHROMIUM_FLAGS = [
	"--no-sandbox",
	"--disable-setuid-sandbox",
	"--disable-namespace-sandbox",
	"--disable-seccomp-filter-sandbox",
	"--disable-gpu-sandbox",
	"--no-zygote",
	"--single-process",
	"--disable-web-security",
	// DevTools stays on loopback (puppeteer adds --remote-debugging-port=0).
	"--remote-debugging-address",
] as const;

export class ChromiumSandboxError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "ChromiumSandboxError";
	}
}

/** Throws when `args` contains a forbidden flag. */
export function assertSandboxedArgs(args: readonly string[]): void {
	const bad = args.filter((arg) => FORBIDDEN_CHROMIUM_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`)));
	if (bad.length > 0) {
		throw new ChromiumSandboxError(`Refusing to start Chromium with ${bad.join(", ")}: demo checks run only inside Chromium's sandbox.`);
	}
}

/** Every request (except the proxy itself) goes to a proxy at a closed port,
 * and the host resolver answers nothing: the second network layer under the
 * request interception. */
const DEAD_PROXY = "http://127.0.0.1:9";

/** Our flags on top of puppeteer's defaults (kept minimal). */
export const HOSTED_CHROMIUM_ARGS = [
	// No GPU in a Fly machine; skip the GPU process.
	"--disable-gpu",
	`--proxy-server=${DEAD_PROXY}`,
	// Remove the implicit loopback bypass: the page cannot reach this server.
	"--proxy-bypass-list=<-loopback>",
	"--host-resolver-rules=MAP * ~NOTFOUND",
	"--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
	"--disable-component-update",
	"--disable-domain-reliability",
	"--no-pings",
	"--no-default-browser-check",
] as const;

/** Puppeteer defaults we drop: the page gets Chromium's popup blocker. */
const DROPPED_DEFAULT_ARGS = new Set(["--disable-popup-blocking"]);

/** The complete argv (minus the DevTools port flag puppeteer adds), checked. */
export async function hostedChromiumArgs(
	defaultArgs: (options: { headless: boolean; userDataDir: string; args: string[] }) => string[] | Promise<string[]>,
	userDataDir: string,
): Promise<string[]> {
	const args = (await defaultArgs({ headless: true, userDataDir, args: [...HOSTED_CHROMIUM_ARGS] })).filter((arg) => !DROPPED_DEFAULT_ARGS.has(arg));
	assertSandboxedArgs(args);
	return args;
}

/** Chromium gets no server secrets: a minimal environment, HOME and TMPDIR in
 * the throwaway profile (also so Debian's wrapper finds no per-user init file
 * and no CHROMIUM_FLAGS). */
export function hostedChromiumEnv(profileDir: string, env: Record<string, string | undefined> = process.env): Record<string, string> {
	return {
		PATH: env.PATH || "/usr/bin:/bin",
		HOME: profileDir,
		TMPDIR: profileDir,
		LANG: "C.UTF-8",
		...(env.TZ ? { TZ: env.TZ } : {}),
	};
}

// ─── Page request policy ─────────────────────────────────────────────────────

/** Hosted request filter: in-memory documents only (pure; exported for tests). */
export function isHostedPageRequestAllowed(url: string): boolean {
	try {
		const parsed = new URL(url);
		if (parsed.protocol === "data:" || parsed.protocol === "blob:") return true;
		return url === "about:blank" || url === "about:srcdoc";
	} catch {
		return false;
	}
}

// ─── Fair concurrency gate ───────────────────────────────────────────────────

export class DemoCheckBusyError extends Error {
	constructor(waitedMs: number) {
		super(`All demo browser slots on this server stayed busy for ${Math.round(waitedMs / 1000)}s; try run_demo again shortly.`);
		this.name = "DemoCheckBusyError";
	}
}

export class DemoCheckTimeoutError extends Error {
	constructor(timeoutMs: number) {
		super(`The demo check took longer than ${Math.round(timeoutMs / 1000)}s and was stopped (an endless loop or a page that never finishes loading?).`);
		this.name = "DemoCheckTimeoutError";
	}
}

interface Waiter {
	grant(): void;
}

/** Slots for checks: at most `concurrency` on the machine and `perUser` per
 * tenant. A freed slot goes to the waiting tenant served longest ago, so a
 * user with many queued checks cannot hold back the others. Tenants are compared by
 * identity (any object). */
export class FairGate {
	private active = 0;
	private readonly activeBy = new Map<object, number>();
	private readonly queues = new Map<object, Waiter[]>();
	/** When each tenant with running or waiting checks was last served. */
	private readonly lastServed = new Map<object, number>();
	private served = 0;
	private limits: Pick<DemoCheckLimits, "concurrency" | "perUser"> = DEMO_CHECK_DEFAULTS;

	/** Resolves with a release function (call it once) when a slot is free;
	 * rejects with DemoCheckBusyError after `queueTimeoutMs`. */
	acquire(tenant: object, limits: Pick<DemoCheckLimits, "concurrency" | "perUser" | "queueTimeoutMs">): Promise<() => void> {
		this.limits = limits;
		return new Promise((resolve, reject) => {
			const waiter: Waiter = {
				grant: () => {
					clearTimeout(timer);
					let released = false;
					resolve(() => {
						if (released) return;
						released = true;
						this.release(tenant);
					});
				},
			};
			const timer = setTimeout(() => {
				const queue = this.queues.get(tenant);
				const at = queue?.indexOf(waiter) ?? -1;
				if (queue && at >= 0) {
					queue.splice(at, 1);
					if (queue.length === 0) {
						this.queues.delete(tenant);
						if (!this.activeBy.has(tenant)) this.lastServed.delete(tenant);
					}
				}
				reject(new DemoCheckBusyError(limits.queueTimeoutMs));
			}, limits.queueTimeoutMs);
			const queue = this.queues.get(tenant);
			if (queue) queue.push(waiter);
			else this.queues.set(tenant, [waiter]);
			this.pump();
		});
	}

	/** Checks running now (for tests and diagnostics). */
	stats(): { active: number; waiting: number } {
		let waiting = 0;
		for (const queue of this.queues.values()) waiting += queue.length;
		return { active: this.active, waiting };
	}

	private release(tenant: object): void {
		this.active--;
		const n = (this.activeBy.get(tenant) ?? 1) - 1;
		if (n > 0) this.activeBy.set(tenant, n);
		else {
			this.activeBy.delete(tenant);
			if (!this.queues.has(tenant)) this.lastServed.delete(tenant);
		}
		this.pump();
	}

	private pump(): void {
		while (this.active < this.limits.concurrency) {
			// The waiting tenant under its cap that was served longest ago (never
			// served first; ties keep arrival order).
			let picked: object | undefined;
			let pickedAt = Infinity;
			for (const tenant of this.queues.keys()) {
				if ((this.activeBy.get(tenant) ?? 0) >= this.limits.perUser) continue;
				const at = this.lastServed.get(tenant) ?? -1;
				if (at < pickedAt) {
					picked = tenant;
					pickedAt = at;
				}
			}
			if (picked === undefined) return;
			const queue = this.queues.get(picked)!;
			const waiter = queue.shift()!;
			if (queue.length === 0) this.queues.delete(picked);
			this.lastServed.set(picked, ++this.served);
			this.active++;
			this.activeBy.set(picked, (this.activeBy.get(picked) ?? 0) + 1);
			waiter.grant();
		}
	}
}

/** One gate per server process (Next compiles modules separately). */
const GATE_KEY = Symbol.for("lh.agent.demo-check.gate.v1");
export function demoCheckGate(): FairGate {
	const g = globalThis as typeof globalThis & { [GATE_KEY]?: FairGate };
	return (g[GATE_KEY] ??= new FairGate());
}

/** The current user's fairness key: an object from the per-user registry
 * state. Hosted with no user context throws (fails closed). */
const TENANT_KEY = Symbol.for("lh.agent.demo-check.tenant.v1");
function currentTenant(): object {
	return registryState(TENANT_KEY, () => ({}));
}

// ─── One check ───────────────────────────────────────────────────────────────

/** Launch error → a clear tool error; a sandbox failure says so. */
export function chromiumLaunchError(error: unknown): Error {
	const message = error instanceof Error ? error.message : String(error);
	if (/no usable sandbox|sandbox/i.test(message)) {
		return new ChromiumSandboxError(
			"Chromium's sandbox could not start on this server, so the demo check was refused " +
				`(demo checks never run without the sandbox). Chromium said: ${message.trim().split("\n").slice(0, 6).join(" ")}`,
			{ cause: error },
		);
	}
	return new Error(`Could not start Chromium for the demo check: ${message}`, { cause: error });
}

/** How long to wait for a killed check to unwind before freeing its slot. */
const KILL_GRACE_MS = 5_000;

/** Run `fn` on a fresh, isolated page of a fresh Chromium, under the gate and
 * the timeout. */
export async function withHostedDemoPage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
	const reason = hostedUnavailableReason();
	if (reason) throw new Error(reason);
	const executablePath = hostedChromiumPath()!;
	const limits = demoCheckLimits();
	const tenant = currentTenant();
	const release = await demoCheckGate().acquire(tenant, limits);

	let browser: Browser | undefined;
	let timedOut = false;
	const run = (async () => {
		const puppeteer = (await import("puppeteer-core")).default;
		const profile = await fsp.mkdtemp(path.join(os.tmpdir(), "orbitutor-demo-check-"));
		try {
			const args = await hostedChromiumArgs((options) => puppeteer.defaultArgs(options), profile);
			try {
				browser = await puppeteer.launch({
					executablePath,
					headless: true,
					ignoreDefaultArgs: true,
					args,
					userDataDir: profile,
					env: hostedChromiumEnv(profile),
					handleSIGINT: false,
					handleSIGTERM: false,
					handleSIGHUP: false,
					timeout: limits.timeoutMs,
				});
			} catch (error) {
				throw chromiumLaunchError(error);
			}
			if (timedOut) throw new DemoCheckTimeoutError(limits.timeoutMs);
			const context = await browser.createBrowserContext({ downloadBehavior: { policy: "deny" } });
			const page = await context.newPage();
			const closeStrangers = (target: Target) => {
				if (target.type() !== "page") return;
				void target.page().then((other) => {
					if (other && other !== page) return other.close();
				}).catch(() => {});
			};
			context.on("targetcreated", closeStrangers);
			try {
				return await fn(page);
			} finally {
				context.off("targetcreated", closeStrangers);
			}
		} finally {
			await browser?.close().catch(() => {});
			browser?.process()?.kill("SIGKILL");
			await fsp.rm(profile, { recursive: true, force: true }).catch(() => {});
		}
	})();

	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			timedOut = true;
			browser?.process()?.kill("SIGKILL");
			reject(new DemoCheckTimeoutError(limits.timeoutMs));
		}, limits.timeoutMs);
	});
	try {
		return await Promise.race([run, deadline]);
	} finally {
		clearTimeout(timer);
		if (timedOut) {
			// The slot frees once the killed browser has unwound (bounded).
			const settled = run.then(() => {}, () => {});
			void Promise.race([settled, new Promise((done) => setTimeout(done, KILL_GRACE_MS))]).then(release);
		} else {
			release();
		}
	}
}

/** The demo browser hooks.ts installs: hosted demo checks when hosted, the
 * package default otherwise. */
export const hostedDemoBrowser: DemoBrowser = {
	available: () => (isHosted() ? hostedUnavailableReason() === null : desktopDemoBrowser.available()),
	unavailableReason: () => (isHosted() ? hostedUnavailableReason() : desktopDemoBrowser.unavailableReason()),
	runDemo: (html, opts) => (isHosted() ? withHostedDemoPage(page => runDemoOnPage(page, html, opts, isHostedPageRequestAllowed)) : desktopDemoBrowser.runDemo(html, opts)),
};
