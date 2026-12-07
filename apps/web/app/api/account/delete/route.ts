/**
 * Hosted account deletion (WS11, src/server/hosted/account.ts).
 * POST {confirm: "<the account email>"} → 200 {deleted: true} and the session
 * cookie cleared; 400 {error} when the body is invalid or the confirmation
 * does not match. Sessions are revoked, the user's rows deleted (cascade)
 * and their stored objects purged. Not found outside hosted mode.
 */

import { handleAccountDelete, isHosted, withUser } from "../../../../src/server/hosted/index.ts";

export const dynamic = "force-dynamic";

const notFound = () => Response.json({ error: "Not found" }, { status: 404 });
const deleteAccount = withUser((request: Request, _context: unknown) => handleAccountDelete(request));

export function POST(request: Request, context: unknown) {
	return isHosted() ? deleteAccount(request, context) : notFound();
}
