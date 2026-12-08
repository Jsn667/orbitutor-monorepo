/**
 * Web-only features that need a real browser on the built app.
 */
import type { ModelCatalogRefreshResponse } from "@orbitutor/core/contracts/models";
import { BYOK_KEY_ID } from "../contracts.ts";
import { expect, test, USER_A } from "../fixtures.ts";
import { browserSignIn } from "../lib/browser.ts";
import { fakeByokKey } from "../lib/hosted-user.ts";
import { FAKE_CATALOG_ROWS } from "../stack/fake-model-catalog.ts";

test.describe("uploads", () => {
	test("a signed-in page turns on browser uploads (the layout mounts the uploads probe)", async ({ stack, page }) => {
		const probe = page.waitForResponse((res) => new URL(res.url()).pathname === "/api/uploads/presign" && res.request().method() === "GET", { timeout: 60_000 });
		await browserSignIn(page, stack.oidc, USER_A);
		const res = await probe;
		expect(res.status(), "the upload policy is served to the signed-in user").toBe(200);
		const policy = (await res.json()) as { maxBytes?: number; types?: unknown[] };
		expect(policy.maxBytes).toBeGreaterThan(0);
		expect(Array.isArray(policy.types) && policy.types.length > 0).toBe(true);
	});
});

test.describe("model catalog refresh", () => {
	test("POST /api/models fetches the stack's fake pi.dev, never the real one, and imports its supportsTemperature rows", async ({ stack, login }) => {
		const a = await login(USER_A);
		// The refresh asks for the shards of the providers A has keys for;
		// earlier suites change A's keys, so A saves an OpenAI key here.
		expect((await a.json(`/api/keys/${BYOK_KEY_ID}`, { method: "PUT", json: { value: fakeByokKey("catalog") } })).status).toBeLessThan(300);
		const before = stack.catalog.requests.length;
		const refresh = await a.json<ModelCatalogRefreshResponse>("/api/models", { method: "POST", json: {} });
		expect(refresh.status, JSON.stringify(refresh.body)).toBe(200);
		expect(["updated", "unchanged"]).toContain(refresh.body.outcome);
		expect(stack.catalog.requests.slice(before)).toContain("/api/models/providers/openai?types=chat");
		const ids = refresh.body.catalog.models.filter((m) => m.provider === "openai").map((m) => m.id);
		for (const row of FAKE_CATALOG_ROWS) expect(ids).toContain(row.id);
	});
});
