/**
 * Uploads, step 1 (WS6, server/uploads.ts).
 * GET: what may be uploaded ({maxBytes, types}).
 * POST {name, size, mime, sha256?} → {uploadId, url, key, headers}: a PUT URL
 * to object storage, valid 5 minutes, bound to the size and content type.
 */

import { handlePresign, handleUploadPolicy, withUser } from "../../../../server/index.ts";

export const dynamic = "force-dynamic";

export const GET = withUser((_request: Request, _context: unknown) => handleUploadPolicy());
export const POST = withUser((request: Request, _context: unknown) => handlePresign(request));
