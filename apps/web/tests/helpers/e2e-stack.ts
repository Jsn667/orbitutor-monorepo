/**
 * The e2e stack pieces the unit tests and scripts share (the mock OIDC
 * provider, the throwaway Postgres cluster, the mock client credentials,
 * the isolation matrix), from apps/web/e2e.
 */
export { startMockOidc, USER_A, USER_B, type MockOidc, type MockUser } from "../../e2e/stack/mock-oidc.ts";
export { createAppDatabase, startPostgres, type PgCluster } from "../../e2e/stack/postgres.ts";
export { MOCK_CLIENT_ID, MOCK_CLIENT_SECRET } from "../../e2e/contracts.ts";

/** The e2e isolation matrix (route-cases.ts), by path: imported dynamically,
 * because it imports @playwright/test, whose types do not belong in this
 * app's type program. */
export const ROUTE_CASES_MODULE = new URL("../../e2e/isolation/route-cases.ts", import.meta.url).href;
