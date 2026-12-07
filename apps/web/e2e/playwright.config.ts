/**
 * Playwright for OrbiTutor on the web (WS13). Run from the repo root:
 * `npm run e2e -w @orbitutor/web` (makes the e2e build, then runs both
 * projects), or `npm run e2e:harness -w @orbitutor/web` (harness only).
 *
 *   harness  — self-tests of the e2e harness (Postgres launcher, mock IdP,
 *              replay router, route inventory, N instances of one build
 *              that change no tracked file). Only the instances test needs
 *              the e2e build.
 *   hosted   — the security, isolation, at-rest, failover and performance
 *              suites against the local stack (e2e/stack): N standalone
 *              servers of ONE `build:e2e` build. Tests whose product
 *              streams have not landed in apps/web are fixme (see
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
