/**
 * Whether the test sign-in (mock-oidc in the real app) is allowed.
 *
 * - `next dev`: allowed with ORBITUTOR_E2E=1 (today's rule).
 * - production builds: allowed only in a build made with
 *   ORBITUTOR_E2E_BUILD=1 (inlined by next.config.ts) AND run with
 *   ORBITUTOR_E2E=1. A real production build has the constant "", so no
 *   runtime env can turn it on.
 */
export function testSignInAllowed(env: Record<string, string | undefined> = process.env): boolean {
	if (env.ORBITUTOR_E2E !== "1") return false;
	if (process.env.NODE_ENV !== "production") return true;
	return process.env.ORBITUTOR_E2E_BUILD === "1";
}
