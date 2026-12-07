/**
 * Web-only features that need a real browser on the built app.
 */
import { expect, test, USER_A } from "../fixtures.ts";
import { browserSignIn } from "../lib/browser.ts";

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
