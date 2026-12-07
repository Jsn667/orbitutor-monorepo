/**
 * Browser side of hosted uploads (WS6): presign → PUT to object storage →
 * finalize. Used only where the desktop bridge (`window.lh`) is absent and
 * the server confirmed uploads (GET /api/uploads/presign answers 200 only in
 * hosted mode). Nothing probes by itself: the hosted shell mounts
 * <HostedUploadsProbe /> (components/hosted-uploads-probe.tsx), so the
 * desktop and a plain browser never make that request.
 */
import { uploadTypeForName } from "@orbitutor/server/lib/upload-types.ts";

export interface UploadPolicy { maxBytes: number; types: { mime: string; extensions: string[] }[] }

export interface FinalizedUpload {
	uploadId: string;
	name: string;
	mime: string;
	size: number;
	sha256: string;
	/** `~/uploads/<uploadId>/<name>`: the rooted path to put in a message. */
	path: string;
}

export class UploadError extends Error {
	constructor(message: string, readonly status?: number) {
		super(message);
		this.name = "UploadError";
	}
}

type Fetch = typeof fetch;

let probe: Promise<UploadPolicy | null> | undefined;
let available = false;
const listeners = new Set<() => void>();

/** The server's upload policy, or null outside hosted mode. Probed once per
 * page; never on the desktop (the bridge is present there). */
export function hostedUploadPolicy(fetchImpl: Fetch = fetch): Promise<UploadPolicy | null> {
	if (typeof window === "undefined" || window.lh) return Promise.resolve(null);
	probe ??= (async () => {
		try {
			const response = await fetchImpl("/api/uploads/presign", { headers: { Accept: "application/json" } });
			if (!response.ok) return null;
			const body = await response.json() as UploadPolicy;
			return typeof body?.maxBytes === "number" && Array.isArray(body.types) ? body : null;
		} catch { return null; }
	})().then((policy) => {
		available = policy !== null;
		for (const listener of listeners) listener();
		return policy;
	});
	return probe;
}

/** For useSyncExternalStore: true once the server confirmed hosted uploads. */
export function subscribeHostedUploads(listener: () => void): () => void {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}
export const hostedUploadsAvailable = () => available;

/** Tests only: forget the probe. */
export function resetHostedUploadsProbe(): void {
	probe = undefined;
	available = false;
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function errorOf(response: Response, fallback: string): Promise<UploadError> {
	let message = fallback;
	try {
		const body = await response.json() as { error?: unknown };
		if (typeof body?.error === "string") message = body.error;
	} catch { /* keep the fallback */ }
	return new UploadError(message, response.status);
}

/** Upload one file and return its finalized record. */
export async function uploadFile(file: File, fetchImpl: Fetch = fetch): Promise<FinalizedUpload> {
	const type = uploadTypeForName(file.name);
	if (!type) throw new UploadError("This file type can't be uploaded.");
	const bytes = await file.arrayBuffer();
	const presign = await fetchImpl("/api/uploads/presign", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ name: file.name, size: bytes.byteLength, mime: type.mime, sha256: await sha256Hex(bytes) }),
	});
	if (!presign.ok) throw await errorOf(presign, "Could not start the upload.");
	const { uploadId, url, headers } = await presign.json() as { uploadId: string; url: string; headers?: Record<string, string> };
	const put = await fetchImpl(url, { method: "PUT", body: bytes, headers: headers ?? { "content-type": type.mime } });
	if (!put.ok) throw new UploadError("The upload did not complete.", put.status);
	const finalize = await fetchImpl("/api/uploads/finalize", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ uploadId }),
	});
	if (!finalize.ok) throw await errorOf(finalize, "Could not finish the upload.");
	return await finalize.json() as FinalizedUpload;
}

/** Upload files one by one for a draft: the rooted paths to insert, and a
 * message per file that failed. */
export async function uploadFilesForDraft(files: readonly File[], fetchImpl: Fetch = fetch): Promise<{ paths: string[]; failures: string[] }> {
	const paths: string[] = [];
	const failures: string[] = [];
	for (const file of files) {
		try { paths.push((await uploadFile(file, fetchImpl)).path); }
		catch (error) { failures.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`); }
	}
	return { paths, failures };
}
