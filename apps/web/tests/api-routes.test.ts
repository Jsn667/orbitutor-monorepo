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

const { isServedApiPath, SERVED_API_PATTERNS, TEST_ONLY_API_PATTERNS } = await import("../server/api-routes.ts");
const { proxy } = await import("../proxy.ts");

const WEB = path.resolve(import.meta.dirname, "..");
const BASE = "http://localhost:3000";

describe("served API routes", () => {
	it("are exactly the route files under app/api", () => {
		const files = fs.globSync("app/api/**/route.ts", { cwd: WEB }).map((file) => `/${path.dirname(file).split(path.sep).join("/").replace(/^app\//, "")}`).sort();
		assert.deepEqual([...SERVED_API_PATTERNS].sort(), files);
	});

	it("test-only routes are served only in test mode, never in a normal production build", () => {
		const keys = ["NODE_ENV", "ORBITUTOR_E2E", "ORBITUTOR_E2E_BUILD"] as const;
		const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
		const live = process.env as Record<string, string | undefined>;
		const set = (env: Partial<Record<(typeof keys)[number], string>>) => {
			for (const k of keys) {
				if (env[k] === undefined) delete live[k];
				else live[k] = env[k];
			}
		};
		try {
			assert.ok(TEST_ONLY_API_PATTERNS.includes("/api/runtime-check"));
			set({ NODE_ENV: "production", ORBITUTOR_E2E: "1" });
			assert.equal(isServedApiPath("/api/runtime-check"), false, "normal production build, even with ORBITUTOR_E2E=1");
			set({ NODE_ENV: "production" });
			assert.equal(isServedApiPath("/api/runtime-check"), false);
			set({ NODE_ENV: "production", ORBITUTOR_E2E: "1", ORBITUTOR_E2E_BUILD: "1" });
			assert.equal(isServedApiPath("/api/runtime-check"), true, "the e2e build with ORBITUTOR_E2E=1");
			set({ NODE_ENV: "development", ORBITUTOR_E2E: "1" });
			assert.equal(isServedApiPath("/api/runtime-check"), true, "dev with ORBITUTOR_E2E=1");
			set({ NODE_ENV: "development" });
			assert.equal(isServedApiPath("/api/runtime-check"), false, "dev without ORBITUTOR_E2E");
			assert.equal(isServedApiPath("/api/chats"), true, "ordinary routes are unaffected");
		} finally {
			for (const k of keys) {
				if (saved[k] === undefined) delete live[k];
				else live[k] = saved[k];
			}
		}
	});

	it("match Next's patterns: one segment per [id], one or more for [...rest], decoded, trailing slash ignored", () => {
		for (const served of ["/api/chats", "/api/chats/", "/api/chats/c1", "/api/chats/c%31/stream", "/api/plugins/p/assets/a/b.css", "/api/auth/callback/mock-oidc", "/api/settings/prompts/teacher/x.md", "/api/healthz"]) assert.equal(isServedApiPath(served), true, served);
		for (const unserved of ["/api", "/api/", "/api/claude-code", "/api/subscriptions", "/api/subscriptions/browser", "/api/chats/c1/nope", "/api/plugins/p/assets", "/api/auth", "/api/nope", "/api/chats/%E0%A4%A"]) assert.equal(isServedApiPath(unserved), false, unserved);
	});

	it("the proxy answers 404 for an unserved path before the session check; a served one without a session is 401", async () => {
		for (const pathname of ["/api/sync/manifest", "/api/sync/graph", "/api/sync/organization", "/api/sync/practice", "/api/sync/lessons/chat_mv27rrra_feff23b6", `/api/sync/images/${"a".repeat(64)}`, "/api/claude-code", "/api/subscriptions", "/api/nope"]) {
			const response = await proxy(new NextRequest(`${BASE}${pathname}`));
			assert.equal(response.status, 404, pathname);
			assert.deepEqual(await response.json(), { error: "Not found" });
		}
		assert.equal((await proxy(new NextRequest(`${BASE}/api/chats`))).status, 401);
	});
});
