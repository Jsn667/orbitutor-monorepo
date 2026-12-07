/**
 * The delegating stores with the package default (the desktop's): every call
 * reaches the fs adapters, with or without a request context (moved from the
 * web app's foundations test when its hooks became unconditional).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-active-stores-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const { SETTINGS_FILE } = await import("#server/config.ts");
const { activeStores, desktopStores, stores } = await import("#server/server/active-stores.ts");
const server = await import("#server/server/stores.ts");
const { authStore } = await import("#server/store/auth.ts");
const { settingsStore } = await import("#server/store/settings.ts");

describe("desktop stores (the default store scope)", () => {
	it("resolve to the fs adapters", () => {
		assert.equal(activeStores(), desktopStores);
		assert.equal(desktopStores.authStore, authStore);
		assert.equal(desktopStores.settingsStore, settingsStore);
		assert.equal(server.stores, stores);
		assert.equal(server.activeStores(), desktopStores);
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
