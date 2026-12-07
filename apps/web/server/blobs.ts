/**
 * Object storage of hosted mode (WS6): Cloudflare R2 in production, MinIO in
 * CI, both through the S3 API. Locally, when no `R2_ENDPOINT` is configured
 * and NODE_ENV is not "production" (or the server is an e2e build,
 * test-mode.ts), a filesystem driver stands in (local dev and tests);
 * production without an endpoint refuses to start the store.
 *
 * Key layout (docs/web-app/PLAN.md, "Postgres schema" and the decisions log):
 *   u/<userId>/img/<sha256>, u/<userId>/uploads/<id>/<name>,
 *   u/<userId>/plugins/<pluginId>/<path>, and exports/<userId>/<id>.zip
 *   (exports sit at the bucket root so an R2 lifecycle rule can match them).
 *
 * `blobsFor(userId)` is the per-user BlobPort the user-data loader hands to
 * adapters: keys are relative to `u/<userId>/` and the prefix is added here.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { PATHS } from "@orbitutor/server/config.ts";
import type { BlobPort } from "./pg/types.ts";
import { optionalEnv, requireEnv } from "./env.ts";
import { testBuildAllowed } from "./test-mode.ts";

/** Presigned URLs live at most this long (WS6 brief: ≤ 5 min). */
export const PRESIGN_MAX_SECONDS = 300;

export interface PresignedPut {
	url: string;
	/** Headers the client must send with the PUT (the signed content type). */
	headers: Record<string, string>;
}

/** The bucket-wide store. Keys are full keys (`u/<id>/…`, `exports/<id>/…`). */
export interface BlobStore {
	readonly kind: "s3" | "fs";
	put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
	get(key: string): Promise<Uint8Array | null>;
	delete(key: string): Promise<void>;
	/** Every key starting with `prefix`, in no particular order. */
	list(prefix: string): Promise<string[]>;
	/** A PUT URL bound to this key, exact content length and content type. */
	presignPut(key: string, options: { contentLength: number; contentType: string; expiresIn: number; origin: string }): Promise<PresignedPut>;
}

const USER_ID = /^[A-Za-z0-9_-]{1,128}$/;
const KEY_SEGMENT_FORBIDDEN = /[\\\u0000-\u001f\u007f]/;

/** Refuse ids that could step outside their prefix. */
export function assertUserId(userId: string): string {
	if (typeof userId !== "string" || !USER_ID.test(userId)) throw new Error("Invalid user id for blob storage");
	return userId;
}

/** A relative key: non-empty `/`-separated segments, none `.`/`..`, no
 * backslash or control characters. Throws otherwise. */
export function assertRelativeKey(key: string, { allowTrailingSlash = false } = {}): string {
	if (typeof key !== "string" || key.length === 0 || key.length > 1024 || key.startsWith("/") || KEY_SEGMENT_FORBIDDEN.test(key)) throw new Error("Invalid blob key");
	const parts = (allowTrailingSlash && key.endsWith("/") ? key.slice(0, -1) : key).split("/");
	if (parts.some((part) => part === "" || part === "." || part === "..")) throw new Error("Invalid blob key");
	return key;
}

/** `u/<userId>/` */
export function userPrefix(userId: string): string {
	return `u/${assertUserId(userId)}/`;
}

/** The full key of a user-relative key. */
export function userKey(userId: string, key: string): string {
	return userPrefix(userId) + assertRelativeKey(key);
}

/** `exports/<userId>/<exportId>.zip` (decisions log: exports sit at the root). */
export function exportKey(userId: string, exportId: string): string {
	if (!/^[A-Za-z0-9_-]{1,128}$/.test(exportId)) throw new Error("Invalid export id");
	return `exports/${assertUserId(userId)}/${exportId}.zip`;
}

// ── S3 driver ───────────────────────────────────────────────────────────────

/** The subset of S3Client this module uses (tests pass a fake). */
export interface S3Like {
	send(command: unknown): Promise<unknown>;
}

export function createS3BlobStore(options: { client: S3Client | S3Like; bucket: string; presign?: (key: string, contentLength: number, contentType: string, expiresIn: number) => Promise<string> }): BlobStore {
	const { client, bucket } = options;
	const send = (command: unknown) => (client as S3Like).send(command);
	const presign = options.presign ?? (async (key: string, contentLength: number, contentType: string, expiresIn: number) => {
		const command = new PutObjectCommand({ Bucket: bucket, Key: key, ContentLength: contentLength, ContentType: contentType });
		// Sign the length and type as headers: a different body size or type
		// no longer matches the signature, so the storage refuses the PUT.
		return getSignedUrl(client as S3Client, command, {
			expiresIn,
			signableHeaders: new Set(["content-length", "content-type"]),
			unhoistableHeaders: new Set(["content-length", "content-type"]),
		});
	});
	return {
		kind: "s3",
		async put(key, bytes, contentType) {
			await send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: contentType, ContentLength: bytes.byteLength }));
		},
		async get(key) {
			try {
				const out = await send(new GetObjectCommand({ Bucket: bucket, Key: key })) as { Body?: { transformToByteArray(): Promise<Uint8Array> } };
				return out.Body ? await out.Body.transformToByteArray() : new Uint8Array();
			} catch (error) {
				const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
				if (e.name === "NoSuchKey" || e.name === "NotFound" || e.$metadata?.httpStatusCode === 404) return null;
				throw error;
			}
		},
		async delete(key) {
			await send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
		},
		async list(prefix) {
			const keys: string[] = [];
			let token: string | undefined;
			do {
				const out = await send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token })) as { Contents?: { Key?: string }[]; IsTruncated?: boolean; NextContinuationToken?: string };
				for (const item of out.Contents ?? []) if (item.Key) keys.push(item.Key);
				token = out.IsTruncated ? out.NextContinuationToken : undefined;
			} while (token);
			return keys;
		},
		async presignPut(key, { contentLength, contentType, expiresIn }) {
			const url = await presign(key, contentLength, contentType, Math.min(expiresIn, PRESIGN_MAX_SECONDS));
			return { url, headers: { "content-type": contentType } };
		},
	};
}

// ── Filesystem driver (local dev and tests only) ────────────────────────────

/** The same-origin route the filesystem driver's presigned PUTs go to. */
export const FS_UPLOAD_ROUTE = "/api/uploads/fs";

// The filesystem driver's presigned PUT is shaped like an S3 SigV4 query
// URL, and is refused the way S3 refuses one (403): the key is the path
// after FS_UPLOAD_ROUTE, the query carries X-Amz-Date, X-Amz-Expires,
// X-Amz-SignedHeaders and X-Amz-Signature, and the signature (HMAC-SHA256,
// lowercase hex) covers the key, the date, the expiry, and the
// content-length and content-type the PUT must send. Any change to the
// path or query, an expired or not-yet-valid date, or other headers fails.

const FS_SIGNED_HEADERS = "content-length;content-type";
const AMZ_DATE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;
/** S3's clock-skew allowance for a date in the future. */
const MAX_FUTURE_SKEW_MS = 15 * 60_000;

function fsSigningKey(): Buffer {
	const holder = globalThis as typeof globalThis & { __lhFsBlobKey?: Buffer };
	if (holder.__lhFsBlobKey) return holder.__lhFsBlobKey;
	// Derived from the auth secret when set, so two local instances agree;
	// otherwise random per process.
	const secret = optionalEnv("BETTER_AUTH_SECRET");
	holder.__lhFsBlobKey = secret ? createHmac("sha256", secret).update("orbitutor-fs-blob-upload-v2").digest() : randomBytes(32);
	return holder.__lhFsBlobKey;
}

function fsSignature(key: string, date: string, expires: string, contentLength: number, contentType: string): Buffer {
	return createHmac("sha256", fsSigningKey()).update(["PUT", key, date, expires, FS_SIGNED_HEADERS, String(contentLength), contentType].join("\n")).digest();
}

const toAmzDate = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "");

function parseAmzDate(value: string): number | null {
	const m = AMZ_DATE.exec(value);
	if (!m) return null;
	const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
	return toAmzDate(ms) === value ? ms : null;
}

/** A filesystem-driver presigned PUT URL for `key`. */
export function fsUploadUrl(key: string, options: { contentLength: number; contentType: string; expiresIn: number; origin: string }, now = Date.now()): string {
	assertRelativeKey(key);
	const date = toAmzDate(now);
	const expires = String(Math.max(1, Math.min(Math.floor(options.expiresIn), PRESIGN_MAX_SECONDS)));
	const url = new URL(`${FS_UPLOAD_ROUTE}/${key.split("/").map(encodeURIComponent).join("/")}`, options.origin);
	url.searchParams.set("X-Amz-Date", date);
	url.searchParams.set("X-Amz-Expires", expires);
	url.searchParams.set("X-Amz-SignedHeaders", FS_SIGNED_HEADERS);
	url.searchParams.set("X-Amz-Signature", fsSignature(key, date, expires, options.contentLength, options.contentType).toString("hex"));
	return url.toString();
}

/** Verify a filesystem-driver PUT against its URL and the content-length and
 * content-type it sends. Returns the object key, or null when the URL is
 * malformed, tampered, expired or not yet valid, or the headers differ
 * from the signed ones. The signature compare is timing-safe. */
export function verifyFsUpload(url: URL, contentLength: number, contentType: string, now = Date.now()): { key: string } | null {
	const prefix = `${FS_UPLOAD_ROUTE}/`;
	if (!url.pathname.startsWith(prefix)) return null;
	let key: string;
	try { key = assertRelativeKey(url.pathname.slice(prefix.length).split("/").map((segment) => decodeURIComponent(segment)).join("/")); }
	catch { return null; }
	const q = url.searchParams;
	const date = q.get("X-Amz-Date") ?? "";
	const expires = q.get("X-Amz-Expires") ?? "";
	const signature = q.get("X-Amz-Signature") ?? "";
	if (q.get("X-Amz-SignedHeaders") !== FS_SIGNED_HEADERS || !/^[0-9a-f]{64}$/.test(signature)) return null;
	if (!/^[1-9]\d{0,5}$/.test(expires) || Number(expires) > PRESIGN_MAX_SECONDS) return null;
	if (!Number.isSafeInteger(contentLength) || contentLength < 0) return null;
	const signedAt = parseAmzDate(date);
	if (signedAt === null) return null;
	const expected = fsSignature(key, date, expires, contentLength, contentType);
	if (!timingSafeEqual(Buffer.from(signature, "hex"), expected)) return null;
	if (now > signedAt + Number(expires) * 1000 || signedAt > now + MAX_FUTURE_SKEW_MS) return null;
	return { key };
}

export function createFsBlobStore(root: string): BlobStore {
	const base = path.resolve(/* turbopackIgnore: true */ root);
	const fileOf = (key: string) => {
		assertRelativeKey(key);
		const file = path.join(/* turbopackIgnore: true */ base, ...key.split("/"));
		const rel = path.relative(base, file);
		if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("Invalid blob key");
		return file;
	};
	async function walk(directory: string, prefix: string, out: string[]): Promise<void> {
		let entries: import("node:fs").Dirent[];
		try { entries = await fs.readdir(directory, { withFileTypes: true }); }
		catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
		for (const entry of entries) {
			if (entry.name.includes(".tmp-")) continue;
			const key = prefix ? `${prefix}/${entry.name}` : entry.name;
			if (entry.isDirectory()) await walk(path.join(directory, entry.name), key, out);
			else if (entry.isFile()) out.push(key);
		}
	}
	return {
		kind: "fs",
		async put(key, bytes) {
			const file = fileOf(key);
			await fs.mkdir(path.dirname(file), { recursive: true });
			const temp = `${file}.tmp-${randomBytes(6).toString("hex")}`;
			await fs.writeFile(temp, bytes);
			await fs.rename(temp, file);
		},
		async get(key) {
			try { return new Uint8Array(await fs.readFile(fileOf(key))); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "EISDIR") return null; throw error; }
		},
		async delete(key) {
			await fs.rm(fileOf(key), { force: true });
		},
		async list(prefix) {
			// Walk the deepest directory the prefix names, then filter.
			const slash = prefix.lastIndexOf("/");
			const dirKey = slash === -1 ? "" : prefix.slice(0, slash);
			if (dirKey) assertRelativeKey(dirKey);
			const out: string[] = [];
			await walk(dirKey ? path.join(base, ...dirKey.split("/")) : base, dirKey, out);
			return out.filter((key) => key.startsWith(prefix));
		},
		async presignPut(key, { contentLength, contentType, expiresIn, origin }) {
			fileOf(key);
			return { url: fsUploadUrl(key, { contentLength, contentType, expiresIn, origin }), headers: { "content-type": contentType } };
		},
	};
}

/** Where the filesystem driver keeps objects: `ORBITUTOR_BLOB_DIR`, else
 * `<data>/hosted-blobs`. Two local instances must share it to hand a user over. */
export function fsBlobRoot(): string {
	const configured = process.env.ORBITUTOR_BLOB_DIR;
	return configured ? path.resolve(/* turbopackIgnore: true */ configured) : path.join(/* turbopackIgnore: true */ PATHS.data, "hosted-blobs");
}

// ── Selection ────────────────────────────────────────────────────────────────

/** True when the filesystem driver is in use (no S3 endpoint configured). */
export function usesFsBlobDriver(): boolean {
	return !optionalEnv("R2_ENDPOINT");
}

/** Build the store the environment selects. Throws in production without an
 * S3 endpoint: the filesystem driver never serves a normal production build. */
export function createBlobStoreFromEnv(): BlobStore {
	const endpoint = optionalEnv("R2_ENDPOINT");
	if (!endpoint) {
		if (!testBuildAllowed()) throw new Error("R2_ENDPOINT is not set: the filesystem blob driver is not allowed in production");
		return createFsBlobStore(fsBlobRoot());
	}
	const client = new S3Client({
		endpoint,
		region: "auto",
		forcePathStyle: true,
		credentials: { accessKeyId: requireEnv("R2_ACCESS_KEY_ID"), secretAccessKey: requireEnv("R2_SECRET_ACCESS_KEY") },
	});
	return createS3BlobStore({ client, bucket: requireEnv("R2_BUCKET") });
}

const storeGlobal = globalThis as typeof globalThis & { __lhHostedBlobStore?: BlobStore };

/** The process-wide store (anchored on globalThis: Next compiles route modules separately). */
export function blobStore(): BlobStore {
	return storeGlobal.__lhHostedBlobStore ??= createBlobStoreFromEnv();
}

/** Replace the process-wide store (tests), or reset it to the environment's. */
export function configureBlobStore(store: BlobStore | undefined): void {
	storeGlobal.__lhHostedBlobStore = store;
}

/** The user's BlobPort: keys relative to `u/<userId>/`. */
export function blobsFor(userId: string, store: BlobStore = blobStore()): BlobPort {
	const prefix = userPrefix(userId);
	return {
		put: async (key, bytes, contentType) => store.put(userKey(userId, key), bytes, contentType),
		get: async (key) => store.get(userKey(userId, key)),
		delete: async (key) => store.delete(userKey(userId, key)),
		async list(relativePrefix) {
			if (relativePrefix) assertRelativeKey(relativePrefix, { allowTrailingSlash: true });
			const keys = await store.list(prefix + relativePrefix);
			return keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
		},
	};
}
