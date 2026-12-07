import { testSignInAllowed } from "../../../../server/auth-mode.ts";

export const dynamic = "force-dynamic";

export function GET(): Response {
	return Response.json({ testSignIn: testSignInAllowed(), nodeEnv: process.env.NODE_ENV, e2eBuild: process.env.ORBITUTOR_E2E_BUILD === "1" });
}
