/**
 * The e2e stack pieces the unit tests and scripts share (the mock OIDC
 * provider, the throwaway Postgres cluster, the mock client credentials,
 * the isolation matrix), and the Fly config the drain test reads.
 *
 * TEMPORARY (restructure D2): the e2e harness and fly.toml still live in
 * apps/desktop until restructure stream E moves them to apps/web (e2e/,
 * fly.toml). After that move, point these at `../../e2e/…` and
 * `../../fly.toml` (this is the only file that names the old locations).
 */
export { startMockOidc, USER_A, USER_B, type MockOidc, type MockUser } from "../../../desktop/e2e/stack/mock-oidc.ts";
export { createAppDatabase, startPostgres, type PgCluster } from "../../../desktop/e2e/stack/postgres.ts";
export { MOCK_CLIENT_ID, MOCK_CLIENT_SECRET } from "../../../desktop/e2e/contracts.ts";

/** The e2e isolation matrix (route-cases.ts), by path: imported dynamically,
 * because it imports @playwright/test, whose types do not belong in this
 * app's type program. */
export const ROUTE_CASES_MODULE = new URL("../../../desktop/e2e/isolation/route-cases.ts", import.meta.url).href;

/** fly.toml (its kill_timeout must equal the drain's default). */
export const FLY_TOML = new URL("../../../desktop/fly.toml", import.meta.url);
