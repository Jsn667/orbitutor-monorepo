import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-capabilities-"));
process.env.LH_DATA_DIR = path.join(data, "data");
process.env.LH_AUTH_FILE = path.join(data, "auth.json");
delete process.env.LH_DESKTOP_SERVER; delete process.env.LH_DESKTOP_API_SECRET;
test.after(() => fs.rmSync(data, { recursive: true, force: true }));

await import("./helpers/hosted-hooks.ts"); // first: the web app's hooks (server/hooks.ts)
const capabilities = await import("../server/capabilities.ts");
const { HOSTED_CAPABILITIES, HOSTED_ROUTE_GATES, capabilityStates, hostedRouteRefusal } = capabilities;
const { CAPABILITY_IDS } = await import("@orbitutor/ui/components/capabilities.tsx");
const { ROUTE_CASES_MODULE } = await import("./helpers/e2e-stack.ts");
// Typed locally: route-cases.ts imports @playwright/test, whose types (via
// Electron's) break this type program.
const { ROUTE_CASES } = (await import(ROUTE_CASES_MODULE)) as { ROUTE_CASES: Record<string, { methods: Record<string, { kind?: string } | undefined> }> };
const { SETTINGS_SECTIONS } = await import("@orbitutor/server/server/settings-body.ts");
const { createPluginHost } = await import("@orbitutor/server/server/plugin-host.ts");
type PluginHostDependencies = import("@orbitutor/server/server/plugin-host.ts").PluginHostDependencies;

const app = path.resolve(import.meta.dirname, "..");
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

/** The HTTP methods a route module exports (`export function GET`, `export const POST = …`). */
function exportedMethods(file: string): string[] {
	const source = fs.readFileSync(path.join(app, file), "utf8");
	return METHODS.filter((method) => new RegExp(`export\\s+(?:async\\s+)?(?:function|const)\\s+${method}\\b`).test(source));
}
const gateMethods = (gate: (typeof HOSTED_ROUTE_GATES)[number]) => gate.methods ?? exportedMethods(gate.file);
/** The route module this app serves `pattern` from, if any. */
const routeFile = (pattern: string) => path.join("app", ...pattern.split("/").filter(Boolean), "route.ts");

test("the client's capability ids are exactly the server table's", () => {
	assert.deepEqual([...CAPABILITY_IDS].sort(), Object.keys(HOSTED_CAPABILITIES).sort());
});

test("the web app's scope follows PLAN: ChatGPT coming soon, custom endpoint and core plugins on, v1 exclusions off", () => {
	const states = Object.fromEntries(Object.entries(HOSTED_CAPABILITIES).map(([id, spec]) => [id, spec.hosted]));
	assert.deepEqual(states, {
		claudeCode: "off", chatgptSubscription: "coming-soon", copilotSubscription: "off", xaiSubscription: "off",
		communityPlugins: "off", phoneGateway: "off", autoUpdate: "off",
		corePlugins: "on", customEndpoint: "on", demoBrowserChecks: "on", dictation: "on", trash: "off",
	});
	assert.deepEqual(capabilityStates(), states, "the layout's map is the table");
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

test("every route the e2e isolation matrix marks hosted-off is gated or not in this app", () => {
	for (const [pattern, entry] of Object.entries(ROUTE_CASES)) for (const [method, c] of Object.entries(entry.methods)) {
		if (c?.kind !== "hosted-off") continue;
		if (!fs.existsSync(path.join(app, routeFile(pattern))) && !HOSTED_ROUTE_GATES.some((g) => g.pathname === pattern)) continue; // not mounted
		const methods = method === "*" ? ["GET", "POST"] : [method];
		for (const m of methods) assert(HOSTED_ROUTE_GATES.some((g) => g.pathname === pattern && gateMethods(g).includes(m)), `${m} ${pattern}`);
	}
});

test("the desktop-only routes are not in this app (not mounted, so absent)", () => {
	for (const pattern of ["/api/claude-code", "/api/subscriptions", "/api/subscriptions/browser", "/api/sync/manifest", "/api/sync/graph", "/api/sync/organization", "/api/sync/practice", "/api/sync/lessons/[family]", "/api/sync/images/[sha256]"]) {
		assert.equal(fs.existsSync(path.join(app, routeFile(pattern))), false, pattern);
	}
});

test("each out-of-scope route and method is a 404 JSON", async () => {
	for (const gate of HOSTED_ROUTE_GATES) for (const method of gateMethods(gate)) {
		const response = hostedRouteRefusal(gate.pathname, method);
		assert(response, `${method} ${gate.pathname} must be refused`);
		assert.equal(response.status, 404);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), { error: "Not available in the web app." });
	}
});

test("spelling variants of a gated path are refused too", () => {
	for (const [pathname, method] of [
		["/api/settings/claude%43ode", "PUT"], ["/api/settings/claudeCode", "put"], ["/api/plugins/", "POST"],
	] as const) assert.equal(hostedRouteRefusal(pathname, method)?.status, 404, `${method} ${pathname}`);
});

test("in-scope routes pass through", () => {
	for (const [pathname, method] of [
		["/api/plugins", "GET"], ["/api/plugins/flashcards", "PUT"], ["/api/plugins/flashcards/call", "POST"],
		["/api/plugins/flashcards/documents/markdown", "POST"], ["/api/custom-provider", "PUT"], ["/api/stt/token", "GET"],
		["/api/settings/appearance", "PUT"], ["/api/settings/general", "PUT"], ["/api/keys", "GET"], ["/api/models", "GET"],
		["/api/chats", "GET"], ["/api/claude-code-ish", "GET"], ["/api/settings/claudecode", "PUT"], ["/api/subscriptions%", "GET"],
	] as const) assert.equal(hostedRouteRefusal(pathname, method), null, `${method} ${pathname}`);
});

test("plugin discovery loads Core plugins and never reads community packages", async () => {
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
	const host = createPluginHost(deps);
	try {
		await host.initialize();
		assert.deepEqual({ ids: host.list().map((p) => `${p.origin}:${p.id}`).sort(), conflicts: host.conflicts() }, { ids: ["core:official"], conflicts: [] });
	} finally { await host.dispose(); }
});
