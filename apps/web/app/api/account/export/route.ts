/**
 * Hosted account export (WS11, src/server/hosted/account.ts).
 * GET → a ZIP of the user's data, streamed: manifest.json, account.json,
 * keys.json (key names only), data/<table>.json, files/<blob key>.
 * Not found outside hosted mode.
 */

import { handleAccountExport, isHosted, withUser } from "../../../../src/server/hosted/index.ts";

export const dynamic = "force-dynamic";

const notFound = () => Response.json({ error: "Not found" }, { status: 404 });
const exportAccount = withUser((request: Request, _context: unknown) => handleAccountExport(request));

export function GET(request: Request, context: unknown) {
	return isHosted() ? exportAccount(request, context) : notFound();
}
