import { healthResponse } from "@/src/server";

/** Hosted health check (Fly checks, the e2e stack): no auth, no database, no
 * user data (src/server/hosted/shutdown.ts). */
export const dynamic = "force-dynamic";

export function GET(): Response {
	return healthResponse();
}
