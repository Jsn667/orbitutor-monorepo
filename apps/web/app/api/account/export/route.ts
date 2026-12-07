/**
 * Account export (WS11, server/account.ts).
 * GET → a ZIP of the user's data, streamed: manifest.json, account.json,
 * keys.json (key names only), data/<table>.json, files/<blob key>.
 */

import { handleAccountExport, withUser } from "../../../../server/index.ts";

export const dynamic = "force-dynamic";

export const GET = withUser((request: Request, _context: unknown) => handleAccountExport(request));
