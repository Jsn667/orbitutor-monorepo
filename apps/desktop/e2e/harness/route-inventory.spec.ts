import { expect, test } from "@playwright/test";
import { caseFor, pathValues, ROUTE_CASES, type ForeignIds } from "../isolation/route-cases.ts";
import { exportedMethods, fillPattern, routeInventory } from "../lib/route-inventory.ts";

/** The 47 routes on main when WS13 started (wave 0). New ones may appear;
 * none of these may silently vanish from the inventory. */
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
			if (!entry.pending) stale.push(`${pattern}: no such route`);
			continue;
		}
		if (entry.pending) stale.push(`${pattern}: exists now, remove "pending: ${entry.pending}" and classify its methods`);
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
