/**
 * Playwright for OrbiTutor on the web (WS13). Run: `npm run e2e -w orbitutor`.
 *
 *   harness  — self-tests of the e2e harness (Postgres launcher, mock IdP,
 *              replay router, route inventory). No app needed; run now.
 *   hosted   — the security, isolation, at-rest, failover and performance
 *              suites against the local stack (e2e/stack). Tests whose
 *              product streams have not landed are fixme (see
 *              lib/product-gates.ts). One worker: the stack is shared.
 */
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
	testDir: ".",
	outputDir: ".results/test-results",
	forbidOnly: !!process.env.CI,
	retries: 0,
	reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: ".results/report" }]] : "list",
	timeout: 120_000,
	expect: { timeout: 10_000 },
	use: { ...devices["Desktop Chrome"], trace: "retain-on-failure" },
	projects: [
		{ name: "harness", testMatch: "harness/**/*.spec.ts", fullyParallel: true },
		{ name: "hosted", testMatch: "suites/**/*.spec.ts", workers: 1 },
	],
});
