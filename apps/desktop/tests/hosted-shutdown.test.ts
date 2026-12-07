/**
 * Hosted drain and eviction (WS3): the SIGTERM sequence runs in the spike's
 * order (refuse turns → await turns ≤ deadline → flush → release → close SSE
 * → dispose), idle eviction after 15 min without requests, turns, jobs or
 * SSE, and the health route.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";

// The health route imports the server barrel: keep every data path in a temp dir.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-shutdown-"));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
delete process.env.ORBITUTOR_HOSTED;
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(directory, { recursive: true, force: true }));
import {
	DEFAULT_KILL_TIMEOUT_S,
	DRAIN_MARGIN_MS,
	drainMachine,
	drainRefusal,
	evictIdleUsers,
	IDLE_EVICTION_MS,
	isDraining,
	registerSseClient,
	resetShutdownStateForTests,
	touchUser,
	turnWaitMs,
	type MachineControl,
} from "../src/server/hosted/shutdown.ts";

interface Fake extends MachineControl {
	log: string[];
	now: number;
	running: Map<string, number>;
	jobs: Set<string>;
	users: string[];
}

function fakeMachine(users: string[]): Fake {
	const fake: Fake = {
		log: [],
		now: 0,
		running: new Map(),
		jobs: new Set(),
		users: [...users],
		clock: () => fake.now,
		loadedUsers: () => [...fake.users],
		async turnsRunning(userId) {
			const left = fake.running.get(userId) ?? 0;
			if (left > 0) fake.running.set(userId, left - 1);
			return left > 0;
		},
		jobsRunning: async (userId) => fake.jobs.has(userId),
		async flush(userId) { fake.log.push(`flush:${userId}`); },
		async release(userIds) { fake.log.push(`release:${userIds.join(",")}`); },
		stopRenewing() { fake.log.push("stop-renewing"); },
		async dispose(userId) { fake.log.push(`dispose:${userId}`); },
		async evict(userId, reason) {
			fake.log.push(`evict:${userId}:${reason}`);
			fake.users = fake.users.filter((u) => u !== userId);
		},
		async sleep(ms) { fake.now += ms; fake.log.push(`sleep:${ms}`); },
	};
	return fake;
}

afterEach(() => {
	resetShutdownStateForTests();
	delete process.env.ORBITUTOR_KILL_TIMEOUT_S;
	delete process.env.ORBITUTOR_HOSTED;
});

describe("SIGTERM drain", () => {
	it("refuses turns, waits for running turns, then flushes, releases, closes SSE and disposes, in that order", async () => {
		const machine = fakeMachine(["u1", "u2"]);
		machine.running.set("u2", 2); // two polls still running
		const sse: string[] = [];
		registerSseClient("u1", () => { sse.push("u1"); machine.log.push("sse-closed:u1"); });
		assert.equal(drainRefusal(), null);
		const draining = drainMachine(machine, { turnWaitMs: 10_000, pollMs: 500 });
		assert.equal(isDraining(), true);
		const refusal = drainRefusal();
		assert.equal(refusal?.status, 503);
		assert.equal(refusal?.headers.get("retry-after"), "2");
		assert.deepEqual(await refusal?.json(), { error: "OrbiTutor is busy. Retrying…" });
		const report = await draining;
		assert.deepEqual(report.steps, ["refuse-turns", "await-turns", "flush", "release", "close-sse", "dispose"]);
		assert.deepEqual(machine.log, ["sleep:500", "sleep:500", "flush:u1", "flush:u2", "release:u1,u2", "stop-renewing", "sse-closed:u1", "dispose:u1", "dispose:u2"]);
		assert.deepEqual(report.turnsStillRunning, []);
		assert.deepEqual(sse, ["u1"]);
		assert.equal(await drainMachine(machine, { turnWaitMs: 0 }), report, "a second SIGTERM shares the first drain");
	});

	it("stops waiting for turns at the deadline and still flushes and releases", async () => {
		const machine = fakeMachine(["u1"]);
		machine.running.set("u1", Number.POSITIVE_INFINITY);
		const report = await drainMachine(machine, { turnWaitMs: 1_200, pollMs: 500 });
		assert.deepEqual(report.turnsStillRunning, ["u1"]);
		assert.equal(machine.now, 1_200);
		assert.deepEqual(machine.log.filter((l) => !l.startsWith("sleep")), ["flush:u1", "release:u1", "stop-renewing", "dispose:u1"]);
	});

	it("a failed flush is reported, and the release still happens", async () => {
		const machine = fakeMachine(["u1", "u2"]);
		machine.flush = async (userId) => {
			if (userId === "u1") throw new Error("db down");
			machine.log.push(`flush:${userId}`);
		};
		const log = console.error;
		console.error = () => {};
		try {
			const report = await drainMachine(machine, { turnWaitMs: 0 });
			assert.deepEqual(report.flushFailed, ["u1"]);
		} finally { console.error = log; }
		assert.ok(machine.log.includes("release:u1,u2"));
	});

	it("waits kill_timeout minus the margin", () => {
		// The fallback matches fly.toml's kill_timeout and the env example.
		const flyKillTimeout = Number(/^kill_timeout\s*=\s*(\d+)/m.exec(fs.readFileSync(new URL("../../web/fly.toml", import.meta.url), "utf8"))?.[1]);
		assert.equal(DEFAULT_KILL_TIMEOUT_S, 300);
		assert.equal(DEFAULT_KILL_TIMEOUT_S, flyKillTimeout);
		assert.match(fs.readFileSync(new URL("../.env.hosted.example", import.meta.url), "utf8"), new RegExp(`^ORBITUTOR_KILL_TIMEOUT_S=${DEFAULT_KILL_TIMEOUT_S}$`, "m"));
		assert.equal(turnWaitMs(), DEFAULT_KILL_TIMEOUT_S * 1000 - DRAIN_MARGIN_MS);
		process.env.ORBITUTOR_KILL_TIMEOUT_S = "300";
		assert.equal(turnWaitMs(), 300_000 - DRAIN_MARGIN_MS);
	});
});

describe("idle eviction", () => {
	it("evicts users with no request for 15 min and no turn, job or SSE stream", async () => {
		const machine = fakeMachine(["idle", "recent", "streaming", "turning", "working"]);
		for (const user of machine.users) touchUser(user, 0);
		machine.now = IDLE_EVICTION_MS;
		touchUser("recent", IDLE_EVICTION_MS - 1);
		const off = registerSseClient("streaming", () => {});
		machine.running.set("turning", 10);
		machine.jobs.add("working");
		assert.deepEqual(await evictIdleUsers(machine), ["idle"]);
		assert.deepEqual(machine.log, ["evict:idle:idle"]);
		off();
		assert.deepEqual(await evictIdleUsers(machine), ["streaming"]);
	});

	it("does nothing while draining", async () => {
		const machine = fakeMachine(["idle"]);
		touchUser("idle", 0);
		machine.now = IDLE_EVICTION_MS * 2;
		await drainMachine(fakeMachine([]), { turnWaitMs: 0 });
		assert.deepEqual(await evictIdleUsers(machine), []);
	});
});

describe("GET /api/healthz", () => {
	it("answers 200 without auth when hosted, 503 while draining, 404 on desktop", async () => {
		const { GET } = await import("../app/api/healthz/route.ts");
		assert.equal(GET().status, 404);
		process.env.ORBITUTOR_HOSTED = "1";
		const ok = GET();
		assert.equal(ok.status, 200);
		assert.deepEqual(await ok.json(), { status: "ok" });
		assert.equal(ok.headers.get("cache-control"), "no-store");
		await drainMachine(fakeMachine([]), { turnWaitMs: 0 });
		assert.equal(GET().status, 503);
	});
});

describe("per-user recovery hook", () => {
	it("runs the configured recovery with the user's context and never throws", async () => {
		const { configureUserRecovery, recoverUserAfterLoad } = await import("../src/server/hosted/recovery.ts");
		const seen: string[] = [];
		configureUserRecovery(async (ctx) => { seen.push(ctx.userId); throw new Error("boom"); });
		const log = console.error;
		console.error = () => {};
		try { await recoverUserAfterLoad({ userId: "u1", sessionId: "", epoch: 3 }); }
		finally { console.error = log; configureUserRecovery(undefined); }
		assert.deepEqual(seen, ["u1"]);
	});
});
