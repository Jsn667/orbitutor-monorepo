/**
 * The API the proxy serves (server/api-routes.ts) is exactly app/api: the
 * generated mounts (mounts.json `include`) plus the app's own routes
 * (`own`). Any other /api path is a 404 before the session check.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import "./helpers/next-async-storage.ts";

const { isServedApiPath, SERVED_API_PATTERNS } = await import("../server/api-routes.ts");
const { proxy } = await import("../proxy.ts");

const WEB = path.resolve(import.meta.dirname, "..");
const BASE = "http://localhost:3000";

describe("served API routes", () => {
	it("are exactly the route files under app/api", () => {
		const files = fs.globSync("app/api/**/route.ts", { cwd: WEB }).map((file) => `/${path.dirname(file).split(path.sep).join("/").replace(/^app\//, "")}`).sort();
		assert.deepEqual([...SERVED_API_PATTERNS].sort(), files);
	});

	it("match Next's patterns: one segment per [id], one or more for [...rest], decoded, trailing slash ignored", () => {
		for (const served of ["/api/chats", "/api/chats/", "/api/chats/c1", "/api/chats/c%31/stream", "/api/plugins/p/assets/a/b.css", "/api/auth/callback/mock-oidc", "/api/settings/prompts/teacher/x.md", "/api/healthz"]) assert.equal(isServedApiPath(served), true, served);
		for (const unserved of ["/api", "/api/", "/api/claude-code", "/api/subscriptions", "/api/subscriptions/browser", "/api/chats/c1/nope", "/api/plugins/p/assets", "/api/auth", "/api/nope", "/api/chats/%E0%A4%A"]) assert.equal(isServedApiPath(unserved), false, unserved);
	});

	it("the proxy answers 404 for an unserved path before the session check; a served one without a session is 401", async () => {
		for (const pathname of ["/api/claude-code", "/api/subscriptions", "/api/nope"]) {
			const response = await proxy(new NextRequest(`${BASE}${pathname}`));
			assert.equal(response.status, 404, pathname);
			assert.deepEqual(await response.json(), { error: "Not found" });
		}
		assert.equal((await proxy(new NextRequest(`${BASE}/api/chats`))).status, 401);
	});
});
