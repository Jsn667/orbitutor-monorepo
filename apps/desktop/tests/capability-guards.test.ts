/**
 * The desktop-only features guard their entry functions with the server
 * package's capability gate (`assertCapability` / `capabilityOn`,
 * packages/server/HOOKS.md group 8): an app that turns a capability off (the
 * web app's table) never probes, launches or reads anything for it. The
 * desktop itself installs no gate (every capability on).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { type TestContext } from "node:test";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "lh-capability-guards-"));
process.env.LH_DATA_DIR = path.join(data, "data");
process.env.LH_AUTH_FILE = path.join(data, "auth.json");
delete process.env.LH_DESKTOP_SERVER; delete process.env.LH_DESKTOP_API_SECRET;
test.after(() => fs.rmSync(data, { recursive: true, force: true }));

const { configureCapabilityGate } = await import("@orbitutor/server/capabilities.ts");
const { claudeCodeEnabled, claudeCodeAvailable } = await import("../src/server/claude-code-config.ts");
const { claudeCodeInstallationStatus } = await import("../src/server/claude-code.ts");
const { createClaudeLauncher } = await import("../src/agent/claude-code/launch.ts");
const { createWebSubscriptionOwner, webSubscriptionOwner, webSubscriptionsEnabled, webSubscriptionRequest } = await import("../src/server/web-subscriptions.ts");
const { subscriptionControlsResponse } = await import("../src/server/web-subscription-http.ts");

class Refused extends Error {}
const OFF = new Set(["claudeCode", "chatgptSubscription", "copilotSubscription", "xaiSubscription"]);

/** A gate with the desktop-only capabilities off, for this test only. */
function gated(t: TestContext) {
	configureCapabilityGate({ isOn: (id) => !OFF.has(id), refusal: (id) => new Refused(`${id} is off`) });
	t.after(() => configureCapabilityGate(undefined));
}

test("gated: Claude Code is never enabled, probed or launched (no store access needed)", async t => {
	gated(t);
	assert.equal(claudeCodeEnabled(), false);
	assert.equal(claudeCodeAvailable(), false);
	await assert.rejects(claudeCodeInstallationStatus(), Refused);
	const launch = createClaudeLauncher({ findBinary: () => assert.fail("must not look for the CLI"), spawnProcess: (() => assert.fail("must not spawn")) as never });
	await assert.rejects(Promise.resolve(launch([], { cwd: data, env: {} } as never)), Refused);
});

test("desktop: the Claude Code launcher still reaches binary discovery", async () => {
	let looked = 0;
	const launch = createClaudeLauncher({ findBinary: () => { looked++; return null; } });
	assert.equal(await launch([], { cwd: data, env: {} } as never), null);
	assert.equal(looked, 1);
});

test("gated: the machine-local subscription owner is unavailable and refuses every provider", async t => {
	assert.equal(webSubscriptionsEnabled(), true, "control: ordinary web owns subscriptions on desktop");
	gated(t);
	assert.equal(webSubscriptionsEnabled(), false);
	assert.throws(() => webSubscriptionOwner(), /unavailable/);
	await assert.rejects(webSubscriptionRequest("lh:chatgpt", "status", {}));
	const response = await subscriptionControlsResponse(new Request("http://localhost:3000/api/subscriptions", { headers: { "x-orbitutor-subscriptions": "1" } }));
	assert.equal(response.status, 404);
	const directory = fs.mkdtempSync(path.join(data, "owner-"));
	const owner = createWebSubscriptionOwner({ directory, chatgptStore: { read: async () => assert.fail("must not read credentials"), write: async () => assert.fail("must not write credentials") } as never });
	t.after(() => owner.close());
	for (const providerId of ["chatgpt", "github-copilot", "xai"]) {
		await assert.rejects(owner.control(providerId, { op: "login" }, "http://localhost:3000"), Refused, providerId);
	}
});
