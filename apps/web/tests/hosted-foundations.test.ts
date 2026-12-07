/**
 * Hosted-mode foundations (web app WS0): the user context, the loaded-user
 * registry and the delegating stores. Desktop (ORBITUTOR_HOSTED unset) must
 * reach the fs adapters exactly as before; hosted must fail closed.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-foundations-"));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
delete process.env.ORBITUTOR_HOSTED;
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

await import("./helpers/hosted-hooks.ts"); // first: the server package hooks (src/server/hosted/hooks.ts)
const { SETTINGS_FILE } = await import("@orbitutor/server/config.ts");
const { isHosted } = await import("../src/server/hosted/mode.ts");
const { runAsUser, currentUser, requireUser } = await import("../src/server/hosted/user-context.ts");
const { configureUserDataLoader, ensureUserData, getLoadedUserData, registerUserData, unregisterUserData } = await import("../src/server/hosted/user-data.ts");
const { stores, activeStores, desktopStores } = await import("../src/server/hosted/active-stores.ts");
const server = await import("@orbitutor/server/server/stores.ts");
const { authStore } = await import("@orbitutor/server/store/auth.ts");
const { settingsStore } = await import("@orbitutor/server/store/settings.ts");
const { createInMemoryUserDataLoader, inMemoryStores } = await import("./helpers/in-memory-user-data.ts");

const ctx = (userId: string) => ({ userId, sessionId: `session-${userId}`, epoch: 1 });
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 1));
const loaded: string[] = [];
function load(userId: string) {
	const data = { stores: inMemoryStores(desktopStores, userId), scratchDir: directory, flush: async () => {}, dispose: async () => {} };
	registerUserData(userId, data);
	loaded.push(userId);
	return data;
}

afterEach(() => {
	delete process.env.ORBITUTOR_HOSTED;
	configureUserDataLoader(undefined);
	for (const userId of loaded.splice(0)) unregisterUserData(userId);
});
after(() => fs.rmSync(directory, { recursive: true, force: true }));

describe("hosted mode switch", () => {
	it("is on only for ORBITUTOR_HOSTED=1, read per call", () => {
		assert.equal(isHosted(), false);
		process.env.ORBITUTOR_HOSTED = "true";
		assert.equal(isHosted(), false);
		process.env.ORBITUTOR_HOSTED = "1";
		assert.equal(isHosted(), true);
	});
});

describe("user context", () => {
	it("is absent outside runAsUser, and requireUser throws", () => {
		assert.equal(currentUser(), undefined);
		assert.throws(() => requireUser(), /No user context/);
	});

	it("propagates across awaits, timers and immediates", async () => {
		await runAsUser(ctx("a"), async () => {
			assert.equal(requireUser().userId, "a");
			await tick();
			assert.equal(requireUser().userId, "a");
			const fromTimer = await new Promise<string | undefined>((resolve) => setTimeout(() => resolve(currentUser()?.userId), 1));
			const fromImmediate = await new Promise<string | undefined>((resolve) => setImmediate(() => resolve(currentUser()?.userId)));
			const fromMicrotask = await new Promise<string | undefined>((resolve) => queueMicrotask(() => resolve(currentUser()?.userId)));
			assert.deepEqual([fromTimer, fromImmediate, fromMicrotask], ["a", "a", "a"]);
		});
		assert.equal(currentUser(), undefined);
	});

	it("keeps concurrent users apart", async () => {
		const seen: string[] = [];
		const run = (userId: string, delay: number) => runAsUser(ctx(userId), async () => {
			for (let i = 0; i < 3; i++) {
				await new Promise((resolve) => setTimeout(resolve, delay));
				seen.push(`${userId}:${requireUser().userId}`);
			}
		});
		await Promise.all([run("a", 1), run("b", 2)]);
		assert.equal(seen.length, 6);
		for (const entry of seen) { const [expected, actual] = entry.split(":"); assert.equal(actual, expected); }
	});

	it("hands out a frozen copy of the context", () => {
		const original = ctx("a");
		runAsUser(original, () => {
			const current = requireUser();
			assert.deepEqual(current, original);
			assert.notEqual(current, original);
			assert.ok(Object.isFrozen(current));
		});
	});
});

describe("desktop stores (ORBITUTOR_HOSTED unset)", () => {
	it("resolve to the fs adapters, with or without a user context", () => {
		assert.equal(activeStores(), desktopStores);
		assert.equal(runAsUser(ctx("a"), () => activeStores()), desktopStores);
		assert.equal(desktopStores.authStore, authStore);
		assert.equal(desktopStores.settingsStore, settingsStore);
		assert.equal(server.stores, stores);
		assert.equal(server.activeStores(), desktopStores, "the package resolves through the installed store scope");
	});

	it("delegate every adapter method", () => {
		assert.deepEqual(Object.keys(stores), Object.keys(desktopStores));
		for (const member of Object.keys(desktopStores) as (keyof typeof desktopStores)[]) {
			assert.deepEqual(Object.keys(stores[member]), Object.keys(desktopStores[member]), member);
			for (const method of Object.values(stores[member] as object)) assert.equal(typeof method, "function", member);
		}
	});

	it("write and read the same files as the adapters", () => {
		stores.settingsStore.writeSettings({ version: 1, appearance: { theme: "light" } });
		assert.equal(JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")).appearance.theme, "light");
		assert.deepEqual(stores.settingsStore.readSettings(), settingsStore.readSettings());
		stores.authStore.setAuthVar("EXA_API_KEY", "desktop-key");
		assert.equal(JSON.parse(fs.readFileSync(process.env.LH_AUTH_FILE!, "utf8")).EXA_API_KEY, "desktop-key");
		stores.authStore.deleteAuthVar("EXA_API_KEY");
		assert.deepEqual(authStore.authVars(), {});
	});

	it("resolve the adapter on every call, so later patches are seen", (t) => {
		t.mock.method(authStore, "authVars", () => ({ PATCHED: "yes" }));
		assert.deepEqual(stores.authStore.authVars(), { PATCHED: "yes" });
	});
});

describe("hosted stores (ORBITUTOR_HOSTED=1)", () => {
	it("throw with no user context, never falling back to the fs adapters", () => {
		process.env.ORBITUTOR_HOSTED = "1";
		assert.throws(() => activeStores(), /No user context/);
		assert.throws(() => stores.authStore.authVars(), /No user context/);
		assert.throws(() => stores.settingsStore.readSettings(), /No user context/);
		assert.throws(() => stores.chatStore.listChats(), /No user context/);
		assert.throws(() => server.effectiveSettings(), /No user context/);
	});

	it("reach rerouted modules too: keys.ts imports cleanly, then fails closed", async () => {
		process.env.ORBITUTOR_HOSTED = "1";
		const keys = await import("@orbitutor/server/server/keys.ts"); // first import: no boot env reflection when hosted
		assert.throws(() => keys.keyStatuses(), /No user context/);
		assert.throws(() => keys.keyValue("LH_TEST_UNSET_KEY"), /No user context/);
	});

	it("throw for a user whose data is not loaded", () => {
		process.env.ORBITUTOR_HOSTED = "1";
		runAsUser(ctx("unloaded"), () => {
			assert.throws(() => stores.authStore.authVars(), /not loaded/);
		});
	});

	it("resolve per call through references captured before the user existed", async () => {
		const captured = stores.authStore; // like plugins.ts / route modules at import
		const a = load("a");
		const b = load("b");
		process.env.ORBITUTOR_HOSTED = "1";
		await Promise.all([
			runAsUser(ctx("a"), async () => { await tick(); captured.setAuthVar("OPENAI_API_KEY", "key-a"); }),
			runAsUser(ctx("b"), async () => { captured.setAuthVar("OPENAI_API_KEY", "key-b"); await tick(); }),
		]);
		assert.deepEqual(a.stores.authVars, { OPENAI_API_KEY: "key-a" });
		assert.deepEqual(b.stores.authVars, { OPENAI_API_KEY: "key-b" });
		assert.equal(runAsUser(ctx("a"), () => captured.authVars().OPENAI_API_KEY), "key-a");
		assert.equal(runAsUser(ctx("a"), () => activeStores()), a.stores);
		delete process.env.ORBITUTOR_HOSTED;
		assert.deepEqual(authStore.authVars(), {}, "the desktop auth file is untouched");
	});
});

describe("loaded-user registry", () => {
	it("fails closed for an unknown user and when no loader is configured", async () => {
		assert.throws(() => getLoadedUserData("nobody"), /not loaded/);
		await assert.rejects(ensureUserData("nobody"), /No user data loader/);
	});

	it("loads each user once, sharing concurrent loads", async (t) => {
		const memory = createInMemoryUserDataLoader((userId) => inMemoryStores(desktopStores, userId));
		t.after(() => memory.cleanup());
		configureUserDataLoader(memory.loader);
		const [first, second] = await Promise.all([ensureUserData("a"), ensureUserData("a")]);
		loaded.push("a");
		assert.equal(first, second);
		assert.equal(await ensureUserData("a"), first);
		assert.deepEqual(memory.loads, ["a"]);
		assert.equal(getLoadedUserData("a"), first);
		assert.ok(fs.statSync(first.scratchDir).isDirectory());
	});

	it("does not cache a failed load", async () => {
		let calls = 0;
		configureUserDataLoader(async () => { calls++; throw new Error("load failed"); });
		await assert.rejects(ensureUserData("a"), /load failed/);
		await assert.rejects(ensureUserData("a"), /load failed/);
		assert.equal(calls, 2);
		assert.throws(() => getLoadedUserData("a"), /not loaded/);
	});

	it("does not cache a loader that throws synchronously", async () => {
		configureUserDataLoader(() => { throw new Error("sync failure"); });
		await assert.rejects(ensureUserData("a"), /sync failure/);
		const memory = createInMemoryUserDataLoader((userId) => inMemoryStores(desktopStores, userId));
		configureUserDataLoader(memory.loader);
		try {
			assert.ok(await ensureUserData("a"));
			loaded.push("a");
		} finally { memory.cleanup(); }
	});
});
