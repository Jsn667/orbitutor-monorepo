import { expect, test } from "@playwright/test";
import { caseFor, pathValues, ROUTE_CASES, type ForeignIds } from "../isolation/route-cases.ts";
import { gated, missing } from "../lib/product-gates.ts";
import { DESKTOP_ONLY, exportedMethods, fillPattern, routeInventory, sharedRoutes, webMounts } from "../lib/route-inventory.ts";

/** The 47 routes on main when WS13 started (wave 0). New ones may appear;
 * none of these may silently vanish from the inventory (served by the web
 * app, or listed as unmounted or desktop-only so the suites check the web
 * app refuses them). */
const BASELINE = [
	"/api/activity",
	"/api/activity/abort",
	"/api/chat",
	"/api/chats",
	"/api/chats/[id]",
	"/api/chats/[id]/artifact-ui",
	"/api/chats/[id]/dismiss",
	"/api/chats/[id]/images/[snapshotId]",
	"/api/chats/[id]/markdown",
	"/api/chats/[id]/settings",
	"/api/chats/[id]/side-chats",
	"/api/chats/[id]/side-chats/[threadId]",
	"/api/chats/[id]/side-chats/[threadId]/stop",
	"/api/chats/[id]/steer",
	"/api/chats/[id]/stream",
	"/api/claude-code",
	"/api/custom-provider",
	"/api/events",
	"/api/graph",
	"/api/graph/costs",
	"/api/graph/coverage/extract",
	"/api/graph/import",
	"/api/graph/nodes/[id]",
	"/api/graph/positions",
	"/api/graph/render-settings",
	"/api/graph/sources",
	"/api/graph/sources/folders/[id]",
	"/api/graph/status",
	"/api/jobs",
	"/api/keys",
	"/api/keys/[id]",
	"/api/models",
	"/api/plugins",
	"/api/plugins/[id]",
	"/api/plugins/[id]/assets/[...file]",
	"/api/plugins/[id]/call",
	"/api/plugins/[id]/documents/markdown",
	"/api/search",
	"/api/settings",
	"/api/settings/[section]",
	"/api/settings/prompts",
	"/api/settings/prompts/[...segment]",
	"/api/stt/token",
	"/api/subscriptions",
	"/api/subscriptions/browser",
	"/api/themes",
	"/api/themes/[id]",
];

const inventory = routeInventory();

test("the inventory finds every baseline API route", () => {
	expect(BASELINE).toHaveLength(47);
	const found = inventory.map((r) => r.pattern);
	expect(found.filter((p) => BASELINE.includes(p))).toEqual([...BASELINE].sort((a, b) => a.localeCompare(b)));
});

test("every route exports at least one HTTP method", () => {
	for (const route of inventory) expect(route.methods, route.file).not.toHaveLength(0);
});

test("the inventory reads each export form the app uses", () => {
	const byPattern = new Map(inventory.map((r) => [r.pattern, r]));
	expect(byPattern.get("/api/chats/[id]")?.methods).toEqual(["GET", "PUT", "DELETE"]);
	expect(byPattern.get("/api/custom-provider")?.methods).toEqual(["GET", "POST", "PATCH", "DELETE"]);
	expect(byPattern.get("/api/plugins")?.methods).toEqual(["GET", "POST"]);
	expect(byPattern.get("/api/events")?.methods).toEqual(["GET"]);
	expect(byPattern.get("/api/plugins/[id]/documents/markdown")?.methods).toEqual(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
	expect(byPattern.get("/api/chats/[id]/images/[snapshotId]")?.params).toEqual(["id", "snapshotId"]);
});

test("exportedMethods handles function, const, list and wrapped exports, and ignores comments", () => {
	const src = `
		export async function GET(req) {}
		export const POST = withUser(async (req) => new Response());
		const h = () => null;
		export { h as PATCH, other as notAMethod };
		// export function DELETE() {}
		/* export const PUT = h; */
		export const dynamic = "force-dynamic";
	`;
	expect(exportedMethods(src)).toEqual(["GET", "POST", "PATCH"]);
});

test("every route and method has an isolation case", () => {
	const unclassified: string[] = [];
	for (const route of inventory) for (const method of route.methods) if (!caseFor(route.pattern, method)) unclassified.push(`${method} ${route.pattern} (${route.file})`);
	expect(unclassified, "classify these in e2e/isolation/route-cases.ts").toEqual([]);
});

test("the classification names no route or method that does not exist", () => {
	const byPattern = new Map(inventory.map((r) => [r.pattern, r]));
	const stale: string[] = [];
	for (const [pattern, entry] of Object.entries(ROUTE_CASES)) {
		const route = byPattern.get(pattern);
		if (!route) {
			if (entry.optional) continue;
			if (!entry.pending) stale.push(`${pattern}: no such route`);
			else if (!missing(entry.pending).length) stale.push(`${pattern}: ${entry.pending} has landed in apps/web but the route is missing`);
			continue;
		}
		for (const method of Object.keys(entry.methods)) if (method !== "*" && !route.methods.includes(method as never)) stale.push(`${method} ${pattern}: not exported`);
	}
	expect(stale).toEqual([]);
});

test("every dynamic segment gets a value for the isolation matrix", () => {
	const ids: ForeignIds = { chatId: "c", practiceChatId: "p", threadId: "t", snapshotId: "s", jobId: "j", nodeId: "n", folderId: "f", themeId: "th", uploadId: "u", pluginId: "pl" };
	for (const route of inventory) expect(() => fillPattern(route.pattern, pathValues(route.pattern, ids)), route.pattern).not.toThrow();
	expect(fillPattern("/api/chats/[id]/images/[snapshotId]", pathValues("/api/chats/[id]/images/[snapshotId]", ids))).toBe("/api/chats/c/images/s");
	expect(fillPattern("/api/settings/prompts/[...segment]", { segment: ["a", "b c"] })).toBe("/api/settings/prompts/a/b%20c");
});

test("the inventory reads routes.json, mounts.json and apps/web only", () => {
	const shared = sharedRoutes();
	const { include, exclude = {} } = webMounts();
	for (const route of inventory) {
		if (route.source === "mounted") {
			expect(include, `${route.file} is generated but not in mounts.json`).toContain(route.pattern);
			expect(route.methods, route.file).toEqual(expect.arrayContaining(shared[route.pattern]!.methods as never[]));
		}
		if (route.source === "unmounted") expect(Object.keys(exclude), route.pattern).toContain(route.pattern);
		if (route.source === "desktop-only") expect(shared[route.pattern], route.pattern).toBeUndefined();
		expect(route.file.startsWith("../desktop"), route.file).toBe(false);
	}
	for (const pattern of include) expect(inventory.find((r) => r.pattern === pattern)?.source, `${pattern} is in mounts.json but has no generated route file`).toBe("mounted");
	for (const pattern of Object.keys(DESKTOP_ONLY)) expect(inventory.find((r) => r.pattern === pattern)?.served, pattern).toBe(false);
});

test("a route the web app does not serve is refused for everyone in the classification", () => {
	const wrong: string[] = [];
	for (const route of inventory.filter((r) => r.source === "desktop-only")) for (const method of route.methods) if (caseFor(route.pattern, method)?.kind !== "hosted-off") wrong.push(`${method} ${route.pattern}`);
	expect(wrong, "classify these hosted-off").toEqual([]);
});

// While the hosted code is still on its way to apps/web (restructure D2),
// most shared routes are unmounted on purpose; once it has landed, an
// unmounted route must be one the web app refuses.
gated(test, ["WS1", "WS2", "WS6", "WS11"], "once the hosted app is in apps/web, every unmounted route is classified hosted-off", () => {
	const wrong: string[] = [];
	for (const route of inventory.filter((r) => r.source === "unmounted")) for (const method of route.methods) if (caseFor(route.pattern, method)?.kind !== "hosted-off") wrong.push(`${method} ${route.pattern}`);
	expect(wrong, "mount these in apps/web/mounts.json, or classify them hosted-off").toEqual([]);
});
