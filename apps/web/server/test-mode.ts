/**
 * The test-only switches of the web app (mock sign-in, the fake model's
 * loopback origin, the filesystem blob driver) and when they may run.
 *
 * - `next dev`, unit tests (NODE_ENV other than production): as before.
 * - Production builds: only in a build made by `npm run build:e2e`, which
 *   bakes ORBITUTOR_E2E_BUILD=1 in at build time (next.config.ts `env`
 *   inlines `process.env.ORBITUTOR_E2E_BUILD`). A normal `next build`
 *   inlines "" there, so `e2eBuild()` is constant false and no runtime
 *   environment can turn a test-only switch on (user decision 2026-12-07:
 *   e2e runs production builds; tests/test-mode.test.ts).
 *
 * Pure: no `node:` import, so proxy.ts may import it.
 */
type Env = Readonly<Record<string, string | undefined>>;

/** Whether this server is a build made for the e2e harness (`build:e2e`).
 * Keep the literal `process.env.ORBITUTOR_E2E_BUILD`: Next replaces it at
 * build time. Under tsx (the unit tests) it reads the real environment. */
export function e2eBuild(): boolean {
	return process.env.ORBITUTOR_E2E_BUILD === "1";
}

/** The local stand-ins (the filesystem blob driver and its upload route):
 * outside production as before; in production only in an e2e build run
 * with ORBITUTOR_E2E=1. */
export function testBuildAllowed(env: Env = process.env, build: boolean = e2eBuild()): boolean {
	return env.NODE_ENV !== "production" || (build && env.ORBITUTOR_E2E === "1");
}

/** Test-only switches that need ORBITUTOR_E2E=1 (mock sign-in, the fake
 * model's origin): that flag, outside production or in an e2e build. */
export function testModeAllowed(env: Env = process.env, build: boolean = e2eBuild()): boolean {
	return env.ORBITUTOR_E2E === "1" && (env.NODE_ENV !== "production" || build);
}
