import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// The desktop's API request policy (src/server/desktop-access.ts, installed by
// the test setup like bootDesktop does) keeps the window capability mandatory
// for the shared custom endpoint editor in desktop mode. Split from
// @orbitutor/server's custom-provider-boundaries test (restructure stream C).
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-custom-desktop-capability-"));
const originalEnv = process.env;
process.env = { ...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}), ...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}), NODE_ENV: "test", HOME: scratch, LH_DATA_DIR: scratch, LH_AUTH_FILE: path.join(scratch, "auth.json"), LH_IGNORE_ENV_KEYS: "1" };
const route = await import("@orbitutor/server/routes/custom-provider.ts");
const { authorizeFixture } = await import("@orbitutor/server/testing/helpers/custom-provider-auth.ts");
after(() => { process.env = originalEnv; fs.rmSync(scratch, { recursive: true, force: true }); });
fs.writeFileSync(path.join(scratch, "auth.json"), "{}");
fs.writeFileSync(path.join(scratch, "settings.json"), JSON.stringify({ version: 1, customProvider: authorizeFixture({ baseUrl: "http://old/v1", authMode: "keyless", models: [{ id: "m" }] }) }));
const get = () => route.GET(new Request("http://localhost/api/custom-provider"));
function mutate(body: unknown, method = "POST", headers: Record<string, string> = {}) {
	return route.POST(new Request("http://localhost/api/custom-provider", { method, headers: { origin: "http://localhost", "content-type": "application/json", "if-match": get().headers.get("etag")!, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
}

test("desktop capability remains mandatory in desktop mode", async () => {
	process.env.LH_DESKTOP_SERVER = "1"; process.env.LH_DESKTOP_API_SECRET = "x".repeat(64);
	assert.equal((await mutate({}, "DELETE")).status, 403);
	assert.equal((await mutate(undefined, "DELETE", { origin: "null", "x-orbitutor-desktop": "x".repeat(64) })).status, 200);
});
