/**
 * The stack pieces the unit tests and the smoke script share: the mock OIDC
 * provider (apps/web/dev), the throwaway Postgres cluster and the isolation
 * matrix (apps/web/e2e).
 */
export { startMockOidc, USER_A, USER_B, type MockOidc, type MockUser } from "../../dev/mock-oidc.ts";
export { createAppDatabase, startPostgres, type PgCluster } from "../../e2e/stack/postgres.ts";

/** The e2e isolation matrix (route-cases.ts), by path: imported dynamically,
 * because it imports @playwright/test, whose types do not belong in this
 * app's type program. */
export const ROUTE_CASES_MODULE = new URL("../../e2e/isolation/route-cases.ts", import.meta.url).href;
