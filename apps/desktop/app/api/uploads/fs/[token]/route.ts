/**
 * Local-only stand-in for a presigned S3 PUT (filesystem blob driver, WS6).
 * 404 in production, outside hosted mode, or when R2_ENDPOINT is set.
 */

import { handleFsUpload } from "@/src/server";

export const dynamic = "force-dynamic";

export async function PUT(request: Request, { params }: { params: Promise<{ token: string }> }) {
	const { token } = await params;
	return handleFsUpload(request, token);
}
