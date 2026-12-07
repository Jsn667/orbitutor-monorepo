/**
 * Hosted uploads (WS6): the browser never sends file bytes through the app.
 *
 *   POST /api/uploads/presign {name, size, mime, sha256?}
 *     → {uploadId, url, key, headers}   (a 'pending' uploads row; a PUT URL
 *       valid ≤ 5 min, bound to the key, the exact size and the content type)
 *   PUT <url> (to R2 / MinIO; the filesystem driver's same-origin dev route locally)
 *   POST /api/uploads/finalize {uploadId}
 *     → {uploadId, name, mime, size, sha256, path}   (size, magic bytes and
 *       sha256 checked; row 'ready'; `path` is how a message references it)
 *
 * A refused finalize deletes the object and the row. The handlers run as
 * `requireUser()`; the routes wrap them with `withUser` (WS1).
 */
import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { bytesMatchMime, isAcceptedUpload, MAX_UPLOAD_BYTES, UPLOAD_TYPES, validUploadName } from "@orbitutor/core/upload-types";
import type { UploadedFile, UploadIntake } from "@orbitutor/server/server/upload-intake.ts";
import { blobStore, PRESIGN_MAX_SECONDS, userKey } from "./blobs.ts";
import { isHosted } from "./mode.ts";
import { optionalEnv, requireEnv } from "./env.ts";
import { UPLOAD_ID, uploadBlobKey, uploadReferencePath, writeUploadToScratch } from "./scratch.ts";
import { requireUser } from "./user-context.ts";
import { getLoadedUserData } from "./user-data.ts";

export interface UploadRow {
	id: string;
	name: string;
	mime: string;
	size: number;
	sha256: string | null;
	r2_key: string;
	status: "pending" | "ready";
}

export interface FinalizedUpload {
	uploadId: string;
	name: string;
	mime: string;
	size: number;
	sha256: string;
	/** `~/uploads/<uploadId>/<name>`: the rooted path a message carries. */
	path: string;
}

// ── Database ────────────────────────────────────────────────────────────────

const poolGlobal = globalThis as typeof globalThis & { __lhHostedUploadsPool?: pg.Pool };

/** Use this pool for upload rows (tests; WS2 may pass its shared pool). */
export function configureUploadsPool(pool: pg.Pool | undefined): void {
	poolGlobal.__lhHostedUploadsPool = pool;
}

function pool(): pg.Pool {
	return poolGlobal.__lhHostedUploadsPool ??= new pg.Pool({ connectionString: requireEnv("DATABASE_URL"), max: 4 });
}

/** One transaction as the app role with `app.user_id` set, so RLS applies. */
async function asUser<T>(userId: string, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
	const client = await pool().connect();
	try {
		await client.query("BEGIN");
		await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
		const result = await fn(client);
		await client.query("COMMIT");
		return result;
	} catch (error) {
		await client.query("ROLLBACK").catch(() => {});
		throw error;
	} finally {
		client.release();
	}
}

/** The user's upload row, or null (another user's id reads as null under RLS). */
export async function readUpload(userId: string, uploadId: string): Promise<UploadRow | null> {
	const result = await asUser(userId, (c) => c.query("SELECT id, name, mime, size, sha256, r2_key, status FROM uploads WHERE user_id = $1 AND id = $2", [userId, uploadId]));
	const row = result.rows[0] as (Omit<UploadRow, "size"> & { size: string | number }) | undefined;
	return row ? { ...row, size: Number(row.size) } : null;
}

// ── Handlers ────────────────────────────────────────────────────────────────

const SHA256_HEX = /^[0-9a-f]{64}$/;
const MAX_JSON_BYTES = 4096;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
	try {
		const text = await request.text();
		if (text.length > MAX_JSON_BYTES) return null;
		const body = JSON.parse(text) as unknown;
		return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
	} catch { return null; }
}

/** GET /api/uploads/presign: what the client may upload. */
export function handleUploadPolicy(): Response {
	return json({ maxBytes: MAX_UPLOAD_BYTES, types: UPLOAD_TYPES.map(({ mime, extensions }) => ({ mime, extensions })) });
}

/** POST /api/uploads/presign */
export async function handlePresign(request: Request): Promise<Response> {
	const { userId } = requireUser();
	const body = await readJson(request);
	if (!body) return json({ error: "Invalid upload request" }, 400);
	const { name, size, mime, sha256 } = body;
	if (typeof name !== "string" || !validUploadName(name)) return json({ error: "Invalid file name" }, 400);
	if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1) return json({ error: "Invalid file size" }, 400);
	if (size > MAX_UPLOAD_BYTES) return json({ error: "Too big. Max 25 MB." }, 413);
	if (typeof mime !== "string" || !isAcceptedUpload(name, mime)) return json({ error: "This file type can't be uploaded." }, 415);
	if (sha256 !== undefined && (typeof sha256 !== "string" || !SHA256_HEX.test(sha256))) return json({ error: "Invalid sha256" }, 400);

	const uploadId = `u_${randomBytes(16).toString("hex")}`;
	const key = userKey(userId, uploadBlobKey(uploadId, name));
	await asUser(userId, (c) => c.query(
		"INSERT INTO uploads (user_id, id, name, mime, size, sha256, r2_key, status) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')",
		[userId, uploadId, name, mime, size, sha256 ?? null, key],
	));
	const origin = optionalEnv("BETTER_AUTH_URL") ?? new URL(request.url).origin;
	const signed = await blobStore().presignPut(key, { contentLength: size, contentType: mime, expiresIn: PRESIGN_MAX_SECONDS, origin });
	return json({ uploadId, url: signed.url, key, headers: signed.headers });
}

/** POST /api/uploads/finalize */
export async function handleFinalize(request: Request): Promise<Response> {
	const { userId } = requireUser();
	const body = await readJson(request);
	const uploadId = body?.uploadId;
	if (typeof uploadId !== "string" || !UPLOAD_ID.test(uploadId)) return json({ error: "Invalid upload id" }, 400);
	const row = await readUpload(userId, uploadId);
	if (!row) return json({ error: "Unknown upload" }, 404);
	const store = blobStore();
	const bytes = await store.get(row.r2_key);
	if (!bytes) return json({ error: "The file has not been uploaded yet." }, 409);

	const refuse = async (error: string, status: number) => {
		await store.delete(row.r2_key);
		await asUser(userId, (c) => c.query("DELETE FROM uploads WHERE user_id = $1 AND id = $2", [userId, uploadId]));
		return json({ error }, status);
	};
	if (bytes.byteLength !== row.size) return refuse("The uploaded file does not match its declared size.", 400);
	if (!bytesMatchMime(bytes, row.mime)) return refuse("The uploaded file is not the type it claims to be.", 415);
	const digest = createHash("sha256").update(bytes).digest("hex");
	if (row.status === "pending" && row.sha256 && row.sha256 !== digest) return refuse("The uploaded file does not match its checksum.", 400);
	if (row.status === "ready" && row.sha256 !== digest) return refuse("The uploaded file changed after it was finalized.", 409);

	if (row.status === "pending") {
		await asUser(userId, (c) => c.query("UPDATE uploads SET status = 'ready', sha256 = $3, finalized_at = now() WHERE user_id = $1 AND id = $2", [userId, uploadId, digest]));
	}
	// On the owner machine, put the file in scratch now; elsewhere it is
	// copied down on demand (materializeReferencedUploads).
	let scratchDir: string | undefined;
	try { scratchDir = getLoadedUserData(userId).scratchDir; } catch { scratchDir = undefined; }
	if (scratchDir) await writeUploadToScratch(scratchDir, uploadId, row.name, bytes);
	const result: FinalizedUpload = { uploadId, name: row.name, mime: row.mime, size: row.size, sha256: digest, path: uploadReferencePath(uploadId, row.name) };
	return json(result);
}

/** The current user's ready uploads, in order, with verified bytes. Returns
 * "unknown" if any id is not a ready upload of this user, and "too-big" when
 * their declared sizes add up to more than `maxTotalBytes` (checked before
 * any object is read). */
export async function readReadyUploads(uploadIds: readonly string[], maxTotalBytes: number): Promise<{ row: UploadRow; bytes: Uint8Array }[] | "unknown" | "too-big"> {
	const { userId } = requireUser();
	const rows: UploadRow[] = [];
	for (const uploadId of uploadIds) {
		const row = UPLOAD_ID.test(uploadId) ? await readUpload(userId, uploadId) : null;
		if (!row || row.status !== "ready") return "unknown";
		rows.push(row);
	}
	if (rows.reduce((total, row) => total + row.size, 0) > maxTotalBytes) return "too-big";
	const out: { row: UploadRow; bytes: Uint8Array }[] = [];
	for (const row of rows) {
		const bytes = await blobStore().get(row.r2_key);
		if (!bytes || createHash("sha256").update(bytes).digest("hex") !== row.sha256) return "unknown";
		out.push({ row, bytes });
	}
	return out;
}

/** readReadyUploads as the import route reads it: names and bytes. */
async function readReadyUploadFiles(uploadIds: readonly string[], maxTotalBytes: number): Promise<UploadedFile[] | "unknown" | "too-big"> {
	const loaded = await readReadyUploads(uploadIds, maxTotalBytes);
	return typeof loaded === "string" ? loaded : loaded.map(({ row, bytes }) => ({ name: row.name, bytes }));
}

/** The upload intake hooks.ts installs in the server package
 * (`configureUploadIntake`, packages/server/HOOKS.md): hosted notes imports
 * name ready uploads by id. Desktop: none (multipart bodies). */
export const hostedUploadIntake: UploadIntake = {
	reader: () => (isHosted() ? readReadyUploadFiles : undefined),
};
