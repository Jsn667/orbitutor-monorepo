/**
 * Tenant isolation of the in-process registries (web app WS5). In hosted mode
 * user B must never reach user A's live state through an id: not A's events,
 * turn stream, turn/job/extraction/plugin-worker aborts, steering, parked
 * dismissals, admission permits or plugin runtime. Work started as a user
 * keeps that user across queue hops. Desktop (ORBITUTOR_HOSTED unset) keeps
 * one shared registry on the same globalThis keys as before.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-tenant-"));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
delete process.env.ORBITUTOR_HOSTED;
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

await import("./helpers/hosted-hooks.ts"); // first: the server package hooks (src/server/hosted/hooks.ts)
const { AssistantMessageEventStream } = await import("@earendil-works/pi-ai/utils/event-stream");
const events = await import("@orbitutor/core/events");
const { buildProbeHandoffSteer } = await import("@orbitutor/core/contracts");
const { runAsUser, requireUser } = await import("../src/server/hosted/user-context.ts");
const { registerUserData, unregisterUserData } = await import("../src/server/hosted/user-data.ts");
const { desktopStores } = await import("../src/server/hosted/active-stores.ts");
const { tenantGlobal, tenantLocal, eachTenant } = await import("../src/server/hosted/tenant.ts");
const { deliverableTo, MACHINE_WIDE_EVENTS } = await import("../src/server/hosted/event-scope.ts");
const { disposeUserRuntime } = await import("../src/server/hosted/user-runtime.ts");
const { eventsResponse } = await import("@orbitutor/server/server/events-stream.ts");
const { registerTurn, unregisterTurn, runningTurn, abortTurn } = await import("@orbitutor/server/server/turn-runs.ts");
const { beginTurn, endTurn, isTurnRunning } = await import("@orbitutor/server/server/turn-liveness.ts");
const { registerJobAbort, unregisterJobAbort, fireJobAbort, isJobLive } = await import("@orbitutor/server/agent/subagents/aborts.ts");
const { extractionStatuses, abortExtraction } = await import("@orbitutor/server/agent/subagents/extraction.ts");
const { parkDismissal, takeParkedDismissal } = await import("@orbitutor/server/server/dismissal-park.ts");
const { compactionInFlight } = await import("@orbitutor/server/server/compaction.ts");
const { registerPluginWorkerActivity, pluginWorkerActivities, abortPluginWorkerActivity } = await import("@orbitutor/server/server/plugin-worker-activity.ts");
const { configureWorkerRequestAdmission, workerRequestStream } = await import("@orbitutor/server/agent/worker-request-admission.ts");
const jobs = await import("@orbitutor/server/server/jobs.ts");
const { POST: abortRoute } = await import("../app/api/activity/abort/route.ts");
const { GET: streamRoute } = await import("../app/api/chats/[id]/stream/route.ts");
const { configureUserDataLoader } = await import("../src/server/hosted/user-data.ts");
const { configureOwnershipForTests } = await import("../src/server/hosted/ownership.ts");
const { USER_A, USER_B } = await import("../e2e/stack/mock-oidc.ts");
const { startTestDb } = await import("./helpers/hosted-pg.ts");
const { startHostedSessions } = await import("./helpers/hosted-session.ts");
type TestDb = Awaited<ReturnType<typeof startTestDb>>;
type HostedSessions = Awaited<ReturnType<typeof startHostedSessions>>;
type SignedInUser = Awaited<ReturnType<HostedSessions["signIn"]>>;

type Stores = typeof desktopStores;
const ctx = (userId: string) => ({ userId, sessionId: `session-${userId}`, epoch: 1 });
const asA = <T>(fn: () => T) => runAsUser(ctx("user-a"), fn);
const asB = <T>(fn: () => T) => runAsUser(ctx("user-b"), fn);
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A member whose listed methods work and whose others throw. */
function partial<T>(label: string, impl: Record<string, unknown>): T {
	return new Proxy(impl, {
		get: (target, method) => method in target ? target[method as string] : () => { throw new Error(`${label}.${String(method)} is not part of this test double`); },
	}) as T;
}

/** Each user owns exactly the chats/jobs/sources listed; the rest of Stores throws. */
function userStores(userId: string, owned: { chats?: string[]; jobs?: Record<string, string>; sources?: string[] } = {}): Stores {
	const out = Object.fromEntries(Object.keys(desktopStores).map((member) => [member, partial(`${userId}:${member}`, {})])) as unknown as Stores;
	const chat = (id: string) => ({ id, title: `${userId} ${id}`, createdAt: "2026-01-01T00:00:00.000Z", messages: [] });
	out.chatStore = partial(`${userId}:chatStore`, {
		getChat: (id: string) => (owned.chats?.includes(id) ? chat(id) : null),
		listChats: () => (owned.chats ?? []).map((id) => ({ id, title: `${userId} ${id}` })),
	});
	out.jobStore = partial(`${userId}:jobStore`, {
		getJob: (id: string) => (owned.jobs?.[id] ? { id, chatId: owned.jobs[id], status: "done", kind: "research" } : null),
		listJobs: () => [],
	});
	out.graphStore = partial(`${userId}:graphStore`, { readSources: () => (owned.sources ?? []).map((id) => ({ id })) });
	out.settingsStore = partial(`${userId}:settingsStore`, { readSettings: () => null });
	out.graphFormatStore = partial(`${userId}:graphFormatStore`, { assertGraphFormat: () => {}, readGraphFormat: () => null });
	return out;
}

const loaded = new Set<string>();
function load(userId: string, stores: Stores) {
	const scratchDir = path.join(directory, "scratch", userId);
	fs.mkdirSync(scratchDir, { recursive: true });
	registerUserData(userId, { stores, scratchDir, flush: async () => {}, dispose: async () => {} });
	loaded.add(userId);
}

function fakeHandle() {
	const handle = { aborted: 0, abort() { handle.aborted++; }, subscribe: () => new ReadableStream<Uint8Array>() };
	return handle;
}

afterEach(async () => {
	process.env.ORBITUTOR_HOSTED = "1";
	for (const userId of ["user-a", "user-b"]) await disposeUserRuntime(userId);
	delete process.env.ORBITUTOR_HOSTED;
	events.configureEventScope(undefined);
	for (const userId of loaded) unregisterUserData(userId);
	loaded.clear();
});
after(() => fs.rmSync(directory, { recursive: true, force: true }));

describe("core event scope", () => {
	it("unconfigured: no scope is stamped and every listener gets every event", () => {
		const got: [string, string | undefined][] = [];
		const off = events.subscribe((event, meta) => got.push([event.type, meta.scope]));
		events.emit("chats-changed", {});
		off();
		assert.deepEqual(got, [["chats-changed", undefined]]);
	});

	it("configured: emit stamps the resolver's scope and filtered subscribers see only theirs", () => {
		let scope: string | undefined = "a";
		events.configureEventScope(() => scope);
		const all: (string | undefined)[] = [];
		const onlyA: ServerEventShape[] = [];
		const offAll = events.subscribe((_event, meta) => all.push(meta.scope));
		const offA = events.subscribe((event) => onlyA.push(event), { scope: (s) => s === "a" });
		events.emit("turn-started", { chatId: "x" });
		scope = "b";
		events.emit("turn-started", { chatId: "y" });
		scope = undefined;
		events.emit("chats-changed", {});
		offAll();
		offA();
		assert.deepEqual(all, ["a", "b", undefined]);
		assert.deepEqual(onlyA, [{ type: "turn-started", chatId: "x" }], "the payload carries no scope field");
	});

	it("a throwing resolver yields an unscoped event; removing the resolver restores the default", () => {
		events.configureEventScope(() => { throw new Error("boom"); });
		const seen: (string | undefined)[] = [];
		const off = events.subscribe((_event, meta) => seen.push(meta.scope));
		const error = console.error;
		console.error = () => {};
		try { events.emit("chats-changed", {}); } finally { console.error = error; }
		events.configureEventScope(undefined);
		events.emit("chats-changed", {});
		off();
		assert.deepEqual(seen, [undefined, undefined]);
		assert.equal(events.currentEventScope(), undefined);
	});
});
type ServerEventShape = Parameters<Parameters<typeof events.subscribe>[0]>[0];

async function readFor(response: Response, ms: number): Promise<string> {
	const reader = response.body!.getReader();
	let text = "";
	const deadline = Date.now() + ms;
	for (;;) {
		const left = deadline - Date.now();
		if (left <= 0) break;
		const next = await Promise.race([reader.read(), delay(left).then(() => null)]);
		if (!next || next.done) break;
		text += new TextDecoder().decode(next.value);
	}
	await reader.cancel();
	return text;
}

describe("GET /api/events (hosted)", () => {
	it("refuses with no user context", () => {
		process.env.ORBITUTOR_HOSTED = "1";
		assert.throws(() => eventsResponse(), /No user context/);
	});

	it("delivers only the signed-in user's events, never another user's or unscoped ones", async () => {
		process.env.ORBITUTOR_HOSTED = "1";
		const streamB = asB(() => eventsResponse());
		const streamA = asA(() => eventsResponse());
		asA(() => events.emit("record-changed", { chatId: "chat_of_a" }));
		events.emit("chats-changed", {}); // no user: unscoped
		asB(() => events.emit("record-changed", { chatId: "chat_of_b" }));
		const [textB, textA] = await Promise.all([readFor(streamB, 50), readFor(streamA, 50)]);
		assert.match(textB, /chat_of_b/);
		assert.doesNotMatch(textB, /chat_of_a/);
		assert.doesNotMatch(textB, /chats-changed/);
		assert.match(textA, /chat_of_a/);
		assert.doesNotMatch(textA, /chat_of_b/);
		assert.doesNotMatch(textA, /user-a|user-b/, "the scope never reaches the wire");
	});

	it("the machine-wide list is empty: an unscoped event reaches no hosted client", () => {
		assert.equal(MACHINE_WIDE_EVENTS.size, 0);
		assert.equal(deliverableTo("user-a", { type: "plugins-changed" } as ServerEventShape, {}), false);
		assert.equal(deliverableTo("user-a", { type: "plugins-changed" } as ServerEventShape, { scope: "user-a" }), true);
		assert.equal(deliverableTo("user-a", { type: "plugins-changed" } as ServerEventShape, { scope: "user-b" }), false);
	});
});

describe("registries keyed by chatId/jobId (hosted)", () => {
	it("B cannot attach to or abort A's running turn, nor see it as running", () => {
		process.env.ORBITUTOR_HOSTED = "1";
		const handle = fakeHandle();
		asA(() => { registerTurn("chat_x", handle); assert.equal(beginTurn("chat_x"), true); });
		asB(() => {
			assert.equal(runningTurn("chat_x"), undefined);
			assert.deepEqual(abortTurn("chat_x"), { ok: false, reason: "not_running" });
			assert.equal(isTurnRunning("chat_x"), false);
		});
		assert.equal(handle.aborted, 0);
		asA(() => {
			assert.equal(runningTurn("chat_x"), handle);
			assert.equal(isTurnRunning("chat_x"), true);
			endTurn("chat_x");
			unregisterTurn("chat_x");
		});
	});

	it("B cannot fire A's job abort", () => {
		process.env.ORBITUTOR_HOSTED = "1";
		const controller = new AbortController();
		asA(() => registerJobAbort("job_1", controller));
		asB(() => {
			assert.equal(isJobLive("job_1"), false);
			assert.equal(fireJobAbort("job_1"), false);
		});
		assert.equal(controller.signal.aborted, false);
		asA(() => { assert.equal(isJobLive("job_1"), true); unregisterJobAbort("job_1"); });
	});

	it("B cannot steer A's live agent", () => {
		process.env.ORBITUTOR_HOSTED = "1";
		load("user-a", userStores("user-a", { chats: ["chat_x"] }));
		load("user-b", userStores("user-b"));
		const steered: unknown[] = [];
		const agent = { steer: (m: unknown) => steered.push(m), followUp: () => {}, state: { messages: [] } };
		asA(() => jobs.registerLiveAgent("chat_x", agent as never));
		const message = { id: "m1", role: "user", content: [{ type: "text", text: "B was here" }], timestamp: 0 };
		asB(() => assert.equal(jobs.steerLiveChat("chat_x", message as never), false));
		assert.deepEqual(steered, []);
		asA(() => jobs.unregisterLiveAgent("chat_x"));
	});

	it("B cannot see or abort A's extraction runs", () => {
		process.env.ORBITUTOR_HOSTED = "1";
		const controller = new AbortController();
		asA(() => {
			const runs = tenantGlobal<{ running: Map<string, unknown> }>("__lhExtractionRuns", () => ({ running: new Map() }));
			runs.running.set("chat_x", { chatId: "chat_x", kind: "chat", phase: "extracting", startedAt: 1, usage: {}, controller });
		});
		asB(() => {
			assert.deepEqual(extractionStatuses(), []);
			assert.equal(abortExtraction("chat_x"), false);
		});
		assert.equal(controller.signal.aborted, false);
		asA(() => assert.equal(extractionStatuses().length, 1));
	});

	it("parked dismissals and compaction state stay with their user", () => {
		process.env.ORBITUTOR_HOSTED = "1";
		asA(() => {
			parkDismissal("chat_x", { type: "dismiss", toolCallId: "c1" });
			tenantGlobal<{ inFlight: Map<string, Promise<void>> }>("__lhCompaction", () => ({ inFlight: new Map() })).inFlight.set("chat_x", Promise.resolve());
		});
		asB(() => {
			assert.equal(takeParkedDismissal("chat_x"), null);
			assert.equal(compactionInFlight("chat_x"), false);
		});
		asA(() => {
			assert.deepEqual(takeParkedDismissal("chat_x"), { type: "dismiss", toolCallId: "c1" });
			assert.equal(compactionInFlight("chat_x"), true);
		});
	});

	it("B cannot list or end A's plugin workers", () => {
		process.env.ORBITUTOR_HOSTED = "1";
		const cancelled: string[] = [];
		const signal = new AbortController();
		asA(() => {
			const update = registerPluginWorkerActivity({ pluginId: "p", pluginName: "P", signal: signal.signal, cancel: (id) => cancelled.push(id) });
			update({ id: "t1", status: "running", definitionId: "d" } as never);
		});
		asB(() => {
			assert.deepEqual(pluginWorkerActivities(), []);
			assert.equal(abortPluginWorkerActivity("p:t1"), false);
		});
		assert.deepEqual(cancelled, []);
		asA(() => assert.equal(pluginWorkerActivities().length, 1));
		signal.abort();
	});

	it("closure-held service state (tenantLocal) is per user; no user throws", () => {
		process.env.ORBITUTOR_HOSTED = "1";
		const runs = tenantLocal(() => new Map<string, string>());
		asA(() => runs().set("k", "a"));
		asB(() => assert.equal(runs().get("k"), undefined));
		asA(() => assert.equal(runs().get("k"), "a"));
		assert.throws(() => runs(), /No user context/);
		assert.throws(() => runningTurn("chat_x"), /No user context/);
	});

	it("eachTenant re-enters every user with state, as that user", () => {
		process.env.ORBITUTOR_HOSTED = "1";
		asA(() => runningTurn("warm"));
		asB(() => runningTurn("warm"));
		const seen: string[] = [];
		eachTenant(() => seen.push(requireUser().userId));
		assert.deepEqual(seen.sort(), ["user-a", "user-b"]);
	});
});

/** Real sessions for the route tests: withUser validates the cookie against
 * Better Auth, claims a lease and loads the user through `routeLoader`. */
describe("routes through withUser (hosted)", () => {
	let db: TestDb;
	let sessions: HostedSessions;
	const prepared = new Map<string, Stores>();
	before(async () => {
		db = await startTestDb();
		sessions = await startHostedSessions(db);
		configureUserDataLoader(async (userId) => {
			const stores = prepared.get(userId);
			if (!stores) throw new Error("no stores prepared for this user");
			const scratchDir = path.join(directory, "scratch", userId);
			fs.mkdirSync(scratchDir, { recursive: true });
			loaded.add(userId);
			return { stores, scratchDir, flush: async () => {}, dispose: async () => {} };
		});
		configureOwnershipForTests({ db: () => db.appPool, recover: async () => {} });
	});
	after(async () => {
		configureUserDataLoader(undefined);
		await sessions.stop();
		await db.stop();
	});

	it("POST /api/activity/abort answers 404 for every kind when the id is another user's, and leaves A's work running", async () => {
		const alice = await sessions.signIn(USER_A);
		const bob = await sessions.signIn(USER_B);
		process.env.ORBITUTOR_HOSTED = "1";
		const asAlice = <T>(fn: () => T) => runAsUser(ctx(alice.userId), fn);
		prepared.set(alice.userId, userStores(alice.userId, { chats: ["chat_a"], jobs: { job_a: "chat_a" }, sources: ["src_a"] }));
		prepared.set(bob.userId, userStores(bob.userId, { chats: ["chat_b"] }));
		const handle = fakeHandle();
		const jobController = new AbortController();
		const extractionController = new AbortController();
		const workerSignal = new AbortController();
		const cancelled: string[] = [];
		asAlice(() => {
			registerTurn("chat_a", handle);
			registerJobAbort("job_a", jobController);
			tenantGlobal<{ running: Map<string, unknown> }>("__lhExtractionRuns", () => ({ running: new Map() }))
				.running.set("src_a", { chatId: "src_a", kind: "notes", phase: "extracting", startedAt: 1, usage: {}, controller: extractionController });
			registerPluginWorkerActivity({ pluginId: "p", pluginName: "P", signal: workerSignal.signal, cancel: (id) => cancelled.push(id) })({ id: "t1", status: "running", definitionId: "d" } as never);
		});
		const post = (user: SignedInUser, body: unknown) => abortRoute(user.request("/api/activity/abort", { json: body }));
		for (const body of [
			{ kind: "turn", id: "chat_a" },
			{ kind: "job", id: "job_a" },
			{ kind: "extraction", id: "chat_a" },
			{ kind: "extraction", id: "src_a" },
			{ kind: "plugin-worker", id: "p:t1" },
		]) {
			const res = await post(bob, body);
			assert.equal(res.status, 404, JSON.stringify(body));
			const text = await res.text();
			assert.doesNotMatch(text, /chat_a|src_a/);
			assert.equal(text.includes(alice.userId), false);
		}
		assert.equal(handle.aborted, 0);
		assert.equal(jobController.signal.aborted, false);
		assert.equal(extractionController.signal.aborted, false);
		assert.deepEqual(cancelled, []);

		// Control: A's own targets still resolve.
		assert.equal((await post(alice, { kind: "turn", id: "chat_a" })).status, 200);
		assert.equal(handle.aborted, 1);
		assert.equal((await post(alice, { kind: "extraction", id: "src_a" })).status, 200);
		assert.equal(extractionController.signal.aborted, true);
		assert.equal((await post(alice, { kind: "turn", id: "chat_unknown" })).status, 404, "hosted: unknown is indistinguishable from foreign");
		workerSignal.abort();
	});

	it("GET /api/chats/[id]/stream: B cannot attach to A's running turn; A can", async () => {
		const alice = await sessions.signIn(USER_A);
		const bob = await sessions.signIn(USER_B);
		process.env.ORBITUTOR_HOSTED = "1";
		prepared.set(alice.userId, userStores(alice.userId, { chats: ["chat_a"] }));
		prepared.set(bob.userId, userStores(bob.userId));
		const handle = fakeHandle();
		let subscribed = 0;
		handle.subscribe = () => { subscribed++; return new ReadableStream<Uint8Array>({ start: (c) => c.close() }); };
		runAsUser(ctx(alice.userId), () => registerTurn("chat_a", handle));
		const get = (user: SignedInUser) => streamRoute(user.request("/api/chats/chat_a/stream"), { params: Promise.resolve({ id: "chat_a" }) });
		const foreign = await get(bob);
		assert.equal(foreign.status, 404);
		assert.equal(subscribed, 0);
		const own = await get(alice);
		assert.equal(own.status, 200);
		assert.equal(subscribed, 1);
		await own.text(); // the hosted wrapper ends with the source
		runAsUser(ctx(alice.userId), () => unregisterTurn("chat_a"));
	});
});

describe("context across queue hops (hosted)", () => {
	it("a wake queued as A fires as A, after the pump's timers, while B's fires as B", async () => {
		process.env.ORBITUTOR_HOSTED = "1";
		load("user-a", userStores("user-a", { chats: ["chat_same"] }));
		load("user-b", userStores("user-b", { chats: ["chat_same"] }));
		const fired: string[] = [];
		jobs.setTurnRunner(async (chatId) => {
			fired.push(`${requireUser().userId}:${chatId}`);
			return 200;
		});
		await Promise.all([
			asA(() => jobs.deliverJobResult(buildProbeHandoffSteer("chat_same"))),
			asB(() => jobs.deliverJobResult(buildProbeHandoffSteer("chat_same"))),
		]);
		assert.deepEqual(fired.sort(), ["user-a:chat_same", "user-b:chat_same"]);
	});
});

describe("worker request admission (hosted)", () => {
	it("one user's saturated pool never holds another user's requests", async () => {
		process.env.ORBITUTOR_HOSTED = "1";
		const POOL_KEY = Symbol.for("lh.worker-request-admission.pool.v1");
		const shared = globalThis as unknown as Record<symbol, unknown>;
		const saved = shared[POOL_KEY];
		delete shared[POOL_KEY];
		configureWorkerRequestAdmission(() => 1);
		const started: string[] = [];
		const stream = workerRequestStream(() => {
			started.push(requireUser().userId);
			return new AssistantMessageEventStream();
		});
		const cancels: AbortController[] = [];
		const request = () => {
			const controller = new AbortController();
			cancels.push(controller);
			stream({ api: "x", provider: "x", id: "x" } as never, { messages: [] } as never, { signal: controller.signal });
		};
		try {
			asA(() => { request(); request(); request(); });
			asB(() => request());
			await delay(5);
			assert.deepEqual(started.sort(), ["user-a", "user-b"], "A holds its one permit, B still gets its own");
		} finally {
			for (const controller of cancels) controller.abort();
			await delay(5);
			if (saved === undefined) delete shared[POOL_KEY];
			else shared[POOL_KEY] = saved;
		}
	});
});

describe("plugin runtimes (hosted)", () => {
	it("each user gets their own runtime under their scratch dir; eviction disposes only theirs", async () => {
		process.env.ORBITUTOR_HOSTED = "1";
		const withPlugins = (userId: string) => Object.assign(userStores(userId), { pluginRecordStores: desktopStores.pluginRecordStores });
		load("user-a", withPlugins("user-a"));
		load("user-b", withPlugins("user-b"));
		const { getPluginHost } = await import("@orbitutor/server/server/plugins.ts");
		const runtimes = () => (globalThis as { __lhHostedPlugins?: Map<string, unknown> }).__lhHostedPlugins;
		const hostA = await asA(() => getPluginHost().catch((error: unknown) => error));
		const hostB = await asB(() => getPluginHost().catch((error: unknown) => error));
		assert.ok(runtimes()?.has("user-a") && runtimes()?.has("user-b"));
		assert.notEqual(runtimes()!.get("user-a"), runtimes()!.get("user-b"));
		assert.ok(!(hostA instanceof Error), String(hostA));
		assert.ok(!(hostB instanceof Error), String(hostB));
		assert.notEqual(hostA, hostB);
		assert.ok(fs.existsSync(path.join(directory, "scratch", "user-a", "community")), "A's plugin package dir is in A's scratch dir (core plugin data: <scratch>/plugins)");
		assert.ok(!fs.existsSync(path.join(process.env.LH_DATA_DIR!, "plugins")), "the machine data dir is untouched");
		await disposeUserRuntime("user-a");
		assert.equal(runtimes()!.has("user-a"), false);
		assert.equal(runtimes()!.has("user-b"), true);
	});
});

describe("desktop (ORBITUTOR_HOSTED unset)", () => {
	it("keeps one registry on the same globalThis keys, with or without a user context", () => {
		const handle = fakeHandle();
		registerTurn("chat_desktop", handle);
		const g = globalThis as { __lhTurnRuns?: Map<string, unknown> };
		assert.equal(g.__lhTurnRuns?.get("chat_desktop"), handle);
		assert.equal(asB(() => runningTurn("chat_desktop")), handle, "a stray context changes nothing on desktop");
		unregisterTurn("chat_desktop");
	});

	it("the abort route keeps its outcomes (an unknown chat's turn is 409, extraction is 200)", async () => {
		const post = (body: unknown) => abortRoute(new Request("http://localhost/api/activity/abort", { method: "POST", body: JSON.stringify(body) }));
		assert.equal((await post({ kind: "turn", id: "chat_nowhere" })).status, 409);
		assert.equal((await post({ kind: "extraction", id: "chat_nowhere" })).status, 200);
	});
});
