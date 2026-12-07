/**
 * Local-only stand-in for a presigned S3 PUT (filesystem blob driver, WS6):
 * `/api/uploads/fs/<object key>?X-Amz-…`, verified by handleFsUpload.
 * 404 in production, outside hosted mode, or when R2_ENDPOINT is set.
 */

import { handleFsUpload } from "../../../../../src/server/hosted/index.ts";

export const dynamic = "force-dynamic";

export async function PUT(request: Request) {
	return handleFsUpload(request);
}
