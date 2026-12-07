/**
 * The filesystem blob driver's stand-in for a presigned S3 PUT (WS6): local
 * dev and tests only. The token in the URL is the grant (key, exact size,
 * content type, expiry), HMAC-signed by blobs.ts. Refused in production,
 * outside hosted mode and whenever an S3 endpoint is configured.
 *
 * The route must stay outside the proxy.ts matcher: Next truncates proxied
 * bodies above 10 MB (docs/web-app/spikes/ws03-fly-replay.md).
 */
import { blobStore, usesFsBlobDriver, verifyFsUploadToken } from "./blobs.ts";
import { isHosted } from "./mode.ts";

/** The fs driver's PUT is allowed only in non-production hosted mode without S3. */
export function fsUploadRouteEnabled(): boolean {
	return isHosted() && process.env.NODE_ENV !== "production" && usesFsBlobDriver();
}

async function readExactly(request: Request, expected: number): Promise<Uint8Array | null> {
	if (!request.body) return expected === 0 ? new Uint8Array() : null;
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > expected) { await reader.cancel().catch(() => {}); return null; }
		chunks.push(value);
	}
	if (total !== expected) return null;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
	return out;
}

export async function handleFsUpload(request: Request, token: string): Promise<Response> {
	if (!fsUploadRouteEnabled()) return Response.json({ error: "Not found" }, { status: 404 });
	const grant = verifyFsUploadToken(token);
	// Like S3: a forged, tampered or expired signature is a 403.
	if (!grant) return Response.json({ error: "Invalid or expired upload URL" }, { status: 403 });
	if (request.headers.get("content-type") !== grant.contentType) return Response.json({ error: "Content type does not match the upload URL" }, { status: 403 });
	const declared = request.headers.get("content-length");
	if (declared !== null && declared !== String(grant.contentLength)) return Response.json({ error: "Content length does not match the upload URL" }, { status: 403 });
	const bytes = await readExactly(request, grant.contentLength);
	if (!bytes) return Response.json({ error: "Body size does not match the upload URL" }, { status: 403 });
	await blobStore().put(grant.key, bytes, grant.contentType);
	return new Response(null, { status: 200 });
}
