/**
 * Account deletion (WS11, server/account.ts).
 * POST {confirm: "<the account email>"} → 200 {deleted: true} and the session
 * cookie cleared; 400 {error} when the body is invalid or the confirmation
 * does not match. Sessions are revoked, the user's rows deleted (cascade)
 * and their stored objects purged.
 */

import { handleAccountDelete, withUser } from "../../../../server/index.ts";

export const dynamic = "force-dynamic";

export const POST = withUser((request: Request, _context: unknown) => handleAccountDelete(request));
