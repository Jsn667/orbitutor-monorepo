import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { type TestContext } from "node:test";

// Desktop-shaped environment; each hosted test flips ORBITUTOR_HOSTED itself.
const data = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-capabilities-"));
process.env.LH_DATA_DIR = path.join(data, "data");
process.env.LH_AUTH_FILE = path.join(data, "auth.json");
delete process.env.ORBITUTOR_HOSTED;
delete process.env.LH_DESKTOP_SERVER; delete process.env.LH_DESKTOP_API_SECRET;
test.after(() => fs.rmSync(data, { recursive: true, force: true }));

await import("./helpers/hosted-hooks.ts"); // first: the server package hooks (src/server/hosted/hooks.ts)
const capabilities = await import("../src/server/hosted/capabilities.ts");
const { HOSTED_CAPABILITIES, HOSTED_ROUTE_GATES, DESKTOP_CAPABILITIES, capabilityStates, hostedRouteRefusal, isHostedCapabilityError } = capabilities;
const { CAPABILITY_IDS, ALL_CAPABILITIES_ON } = await import("@orbitutor/ui/components/capabilities.tsx");
const routeCasesModule: string = "../e2e/isolation/route-cases.ts";
// Typed locally: route-cases.ts imports @playwright/test, whose types (via
// Electron's) break the desktop type program.
const { ROUTE_CASES } = (await import(routeCasesModule)) as { ROUTE_CASES: Record<string, { methods: Record<string, { kind?: string } | undefined> }> };
const { SETTINGS_SECTIONS } = await import("@orbitutor/server/server/settings-body.ts");
const { claudeCodeEnabled, claudeCodeAvailable } = await import("@orbitutor/server/server/claude-code-config.ts");
const { claudeCodeInstallationStatus } = await import("@orbitutor/server/server/claude-code.ts");
const { createClaudeLauncher } = await import("@orbitutor/server/agent/claude-code/launch.ts");
const { createWebSubscriptionOwner, webSubscriptionOwner, webSubscriptionsEnabled, webSubscriptionRequest } = await import("@orbitutor/server/server/web-subscriptions.ts");
const { subscriptionControlsResponse } = await import("@orbitutor/server/server/web-subscription-http.ts");
const { createPluginHost } = await import("@orbitutor/server/server/plugin-host.ts");
type PluginHostDependencies = import("@orbitutor/server/server/plugin-host.ts").PluginHostDependencies;

const app = path.resolve(import.meta.dirname, "..");
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

function hosted(t: TestContext) {
	process.env.ORBITUTOR_HOSTED = "1";
	t.after(() => { delete process.env.ORBITUTOR_HOSTED; });
}
/** The HTTP methods a route module exports (`export function GET`, `export const POST = …`). */
function exportedMethods(file: string): string[] {
	const source = fs.readFileSync(path.join(app, file), "utf8");
	return METHODS.filter((method) => new RegExp(`export\\s+(?:async\\s+)?(?:function|const)\\s+${method}\\b`).test(source));
}
const gateMethods = (gate: (typeof HOSTED_ROUTE_GATES)[number]) => gate.methods ?? exportedMethods(gate.file);

test("the client's capability ids are exactly the server table's", () => {
	assert.deepEqual([...CAPABILITY_IDS].sort(), Object.keys(HOSTED_CAPABILITIES).sort());
	assert.deepEqual(ALL_CAPABILITIES_ON, DESKTOP_CAPABILITIES);
});

test("hosted scope follows PLAN: ChatGPT coming soon, custom endpoint and core plugins on, v1 exclusions off", () => {
	const states = Object.fromEntries(Object.entries(HOSTED_CAPABILITIES).map(([id, spec]) => [id, spec.hosted]));
	assert.deepEqual(states, {
		claudeCode: "off", chatgptSubscription: "coming-soon", copilotSubscription: "off", xaiSubscription: "off",
		communityPlugins: "off", phoneGateway: "off", autoUpdate: "off",
		corePlugins: "on", customEndpoint: "on", demoBrowserChecks: "on", dictation: "on",
	});
});

test("desktop: every capability on, no route refused", () => {
	assert.deepEqual(capabilityStates(), DESKTOP_CAPABILITIES);
	for (const gate of HOSTED_ROUTE_GATES) for (const method of METHODS) assert.equal(hostedRouteRefusal(gate.pathname, method), null, `${method} ${gate.pathname}`);
});

test("every gated route still exists and serves the gated methods", () => {
	for (const gate of HOSTED_ROUTE_GATES) {
		assert(fs.existsSync(path.join(app, gate.file)), `${gate.pathname}: ${gate.file} no longer exists; update HOSTED_ROUTE_GATES`);
		const exported = exportedMethods(gate.file);
		assert(exported.length > 0, `${gate.file} exports no handler`);
		for (const method of gate.methods ?? []) assert(exported.includes(method), `${gate.file} no longer exports ${method}`);
		// The static path must map onto that route module.
		const dir = path.dirname(gate.file).replace(/^app/, "");
		if (!dir.includes("[")) assert.equal(gate.pathname, dir);
	}
	// The one dynamic gate: the claudeCode settings section must still exist.
	assert(Object.hasOwn(SETTINGS_SECTIONS, "claudeCode"), "the claudeCode settings section is gone; update HOSTED_ROUTE_GATES");
});

test("every route the e2e isolation matrix marks hosted-off is gated", () => {
	for (const [pattern, entry] of Object.entries(ROUTE_CASES)) for (const [method, c] of Object.entries(entry.methods)) {
		if (c?.kind !== "hosted-off") continue;
		const methods = method === "*" ? ["GET", "POST"] : [method];
		for (const m of methods) assert(HOSTED_ROUTE_GATES.some((g) => g.pathname === pattern && gateMethods(g).includes(m)), `${m} ${pattern}`);
	}
});

test("hosted: each out-of-scope route and method is a 404 JSON", async t => {
	hosted(t);
	for (const gate of HOSTED_ROUTE_GATES) for (const method of gateMethods(gate)) {
		const response = hostedRouteRefusal(gate.pathname, method);
		assert(response, `${method} ${gate.pathname} must be refused`);
		assert.equal(response.status, 404);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), { error: "Not available in the web app." });
	}
});

test("hosted: spelling variants of a gated path are refused too", async t => {
	hosted(t);
	for (const [pathname, method] of [
		["/api/claude-code/", "GET"], ["/api/settings/claude%43ode", "PUT"], ["/api/settings/claudeCode", "put"],
		["/api/subscriptions/", "POST"], ["/api/subscriptions/browse%72", "GET"], ["/api/plugins/", "POST"],
	] as const) assert.equal(hostedRouteRefusal(pathname, method)?.status, 404, `${method} ${pathname}`);
});

test("hosted: in-scope routes pass through", t => {
	hosted(t);
	for (const [pathname, method] of [
		["/api/plugins", "GET"], ["/api/plugins/flashcards", "PUT"], ["/api/plugins/flashcards/call", "POST"],
		["/api/plugins/flashcards/documents/markdown", "POST"], ["/api/custom-provider", "PUT"], ["/api/stt/token", "GET"],
		["/api/settings/appearance", "PUT"], ["/api/settings/general", "PUT"], ["/api/keys", "GET"], ["/api/models", "GET"],
		["/api/chats", "GET"], ["/api/claude-code-ish", "GET"], ["/api/settings/claudecode", "PUT"], ["/api/subscriptions%", "GET"],
	] as const) assert.equal(hostedRouteRefusal(pathname, method), null, `${method} ${pathname}`);
});

test("hosted: Claude Code is never enabled, probed or launched (no store access needed)", async t => {
	hosted(t);
	// Without a user context, hosted store access throws: the guard comes first.
	assert.equal(claudeCodeEnabled(), false);
	assert.equal(claudeCodeAvailable(), false);
	await assert.rejects(claudeCodeInstallationStatus(), isHostedCapabilityError);
	const launch = createClaudeLauncher({ findBinary: () => assert.fail("must not look for the CLI"), spawnProcess: (() => assert.fail("must not spawn")) as never });
	await assert.rejects(Promise.resolve(launch([], { cwd: data, env: {} } as never)), isHostedCapabilityError);
});

test("desktop: the Claude Code launcher still reaches binary discovery", async () => {
	let looked = 0;
	const launch = createClaudeLauncher({ findBinary: () => { looked++; return null; } });
	assert.equal(await launch([], { cwd: data, env: {} } as never), null);
	assert.equal(looked, 1);
});

test("hosted: the machine-local subscription owner is unavailable and refuses every provider", async t => {
	assert.equal(webSubscriptionsEnabled(), true, "control: ordinary web owns subscriptions on desktop");
	hosted(t);
	assert.equal(webSubscriptionsEnabled(), false);
	assert.throws(() => webSubscriptionOwner(), /unavailable/);
	await assert.rejects(webSubscriptionRequest("lh:chatgpt", "status", {}));
	const response = await subscriptionControlsResponse(new Request("http://localhost:3000/api/subscriptions", { headers: { "x-orbitutor-subscriptions": "1" } }));
	assert.equal(response.status, 404);
	const directory = fs.mkdtempSync(path.join(data, "owner-"));
	const owner = createWebSubscriptionOwner({ directory, chatgptStore: { read: async () => assert.fail("must not read credentials"), write: async () => assert.fail("must not write credentials") } as never });
	t.after(() => owner.close());
	for (const providerId of ["chatgpt", "github-copilot", "xai"]) {
		await assert.rejects(owner.control(providerId, { op: "login" }, "http://localhost:3000"), isHostedCapabilityError, providerId);
	}
});

test("hosted plugin discovery loads Core plugins and never reads community packages", async t => {
	const root = fs.mkdtempSync(path.join(data, "plugins-"));
	const directory = path.join(root, "data", "plugins");
	const core = { directory: path.join(root, "app", "core-plugins"), dataDirectory: path.join(root, "data", "core-plugin-data"), ids: ["official"] };
	const write = (dir: string, id: string) => {
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.4.1", backend: "backend.cjs" }));
		fs.writeFileSync(path.join(dir, "backend.cjs"), "throw Error('backend evaluated')");
	};
	write(path.join(core.directory, "official"), "official");
	write(path.join(directory, "community", "dist"), "community");
	write(path.join(directory, "official", "dist"), "official");
	const deps: PluginHostDependencies = {
		directory, core, appVersion: "0.4.1", installationErrors: { "broken-community": "recovery failed" },
		createServices() { throw new Error("no plugin is enabled"); },
		subscribeEvents() { return () => {}; },
	};
	const list = async () => {
		const host = createPluginHost(deps);
		try { await host.initialize(); return { ids: host.list().map((p) => `${p.origin}:${p.id}`).sort(), conflicts: host.conflicts() }; }
		finally { await host.dispose(); }
	};
	const desktop = await list();
	assert.deepEqual(desktop.ids, ["community:broken-community", "community:community", "core:official"], "control: desktop discovers community packages");
	assert.equal(desktop.conflicts.length, 1);
	hosted(t);
	assert.deepEqual(await list(), { ids: ["core:official"], conflicts: [] });
});
