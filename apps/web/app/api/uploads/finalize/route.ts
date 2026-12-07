/**
 * Hosted uploads, step 3 (WS6, src/server/hosted/uploads.ts).
 * POST {uploadId} → {uploadId, name, mime, size, sha256, path} once the stored
 * object's size, magic bytes and sha256 check out. Not found outside hosted mode.
 */

import { handleFinalize, isHosted, withUser } from "../../../../src/server/hosted/index.ts";

export const dynamic = "force-dynamic";

const finalize = withUser((request: Request, _context: unknown) => handleFinalize(request));

export function POST(request: Request, context: unknown) {
	return isHosted() ? finalize(request, context) : Response.json({ error: "Not found" }, { status: 404 });
}
