/**
 * The filesystem blob driver's stand-in for a presigned S3 PUT (WS6): local
 * dev and tests only. The URL is S3-shaped (blobs.ts `fsUploadUrl`): the
 * key in the path, X-Amz-* query parameters, an HMAC signature over the key,
 * date, expiry, content-length and content-type. Like S3, a tampered,
 * expired or mismatched PUT is a 403. Refused in production, outside hosted
 * mode and whenever an S3 endpoint is configured.
 *
 * The route must stay outside the proxy.ts matcher: Next truncates proxied
 * bodies above 10 MB (docs/web-app/spikes/ws03-fly-replay.md).
 */
import { MAX_UPLOAD_BYTES } from "@orbitutor/server/lib/upload-types.ts";
import { blobStore, usesFsBlobDriver, verifyFsUpload } from "./blobs.ts";
import { isHosted } from "./mode.ts";

/** The fs driver's PUT is allowed only in non-production hosted mode without S3. */
export function fsUploadRouteEnabled(): boolean {
	return isHosted() && process.env.NODE_ENV !== "production" && usesFsBlobDriver();
}

async function readAtMost(request: Request, limit: number): Promise<Uint8Array | null> {
	if (!request.body) return new Uint8Array();
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > limit) { await reader.cancel().catch(() => {}); return null; }
		chunks.push(value);
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
	return out;
}

async function readExactly(request: Request, expected: number): Promise<Uint8Array | null> {
	const bytes = await readAtMost(request, expected);
	return bytes && bytes.byteLength === expected ? bytes : null;
}

const refused = () => Response.json({ error: "Invalid or expired upload URL" }, { status: 403 });

export async function handleFsUpload(request: Request): Promise<Response> {
	if (!fsUploadRouteEnabled()) return Response.json({ error: "Not found" }, { status: 404 });
	const url = new URL(request.url);
	const contentType = request.headers.get("content-type") ?? "";
	const declared = request.headers.get("content-length");
	if (declared !== null) {
		// Check the signature before reading any of the body.
		if (!/^\d{1,9}$/.test(declared)) return refused();
		const grant = verifyFsUpload(url, Number(declared), contentType);
		if (!grant) return refused();
		const bytes = await readExactly(request, Number(declared));
		if (!bytes) return Response.json({ error: "Body size does not match the upload URL" }, { status: 403 });
		await blobStore().put(grant.key, bytes, contentType);
		return new Response(null, { status: 200 });
	}
	// No content-length (an in-process Request): read at most the upload cap,
	// then the signature must cover the actual size.
	const bytes = await readAtMost(request, MAX_UPLOAD_BYTES);
	const grant = bytes && verifyFsUpload(url, bytes.byteLength, contentType);
	if (!bytes || !grant) return refused();
	await blobStore().put(grant.key, bytes, contentType);
	return new Response(null, { status: 200 });
}
