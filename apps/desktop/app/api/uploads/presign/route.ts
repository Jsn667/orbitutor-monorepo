/**
 * Hosted uploads, step 1 (WS6, src/server/hosted/uploads.ts).
 * GET: what may be uploaded ({maxBytes, types}).
 * POST {name, size, mime, sha256?} → {uploadId, url, key, headers}: a PUT URL
 * to object storage, valid 5 minutes, bound to the size and content type.
 * Not found outside hosted mode.
 */

import { handlePresign, handleUploadPolicy, isHosted, withUser } from "@/src/server";

export const dynamic = "force-dynamic";

const notFound = () => Response.json({ error: "Not found" }, { status: 404 });
const policy = withUser(() => handleUploadPolicy());
const presign = withUser(handlePresign);

export function GET(request: Request, context: unknown) {
	return isHosted() ? policy(request, context) : notFound();
}

export function POST(request: Request, context: unknown) {
	return isHosted() ? presign(request, context) : notFound();
}
