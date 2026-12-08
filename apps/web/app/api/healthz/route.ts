import { healthResponse } from "../../../server/index.ts";

/** Health check (Fly checks, the e2e stack): no auth, no database, no
 * user data (server/shutdown.ts). */
export const dynamic = "force-dynamic";

export function GET(): Response {
	return healthResponse();
}
