/**
 * Uploads, step 3 (WS6, server/uploads.ts).
 * POST {uploadId} → {uploadId, name, mime, size, sha256, path} once the stored
 * object's size, magic bytes and sha256 check out.
 */

import { handleFinalize, withUser } from "../../../../server/index.ts";

export const dynamic = "force-dynamic";

export const POST = withUser((request: Request, _context: unknown) => handleFinalize(request));
