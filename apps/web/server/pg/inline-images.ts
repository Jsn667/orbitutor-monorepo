/**
 * Keeps base64 image bytes out of Postgres rows (WS2a). The app's in-memory
 * records keep their images inline, exactly as the fs adapter stores them;
 * only the persisted copy changes.
 *
 * An "image holder" is any object with a string `data` and a string
 * `mimeType`: pi-ai image content blocks (`{type: "image", data, mimeType}`)
 * in user messages, tool results and marker details, and the
 * `ChatRecord.imageSnapshots` values (`{mimeType, data, width, height}`).
 *
 * Persisting replaces each holder's `data` in place (so key order, and with it
 * the JSON text, survives the round trip):
 *  - canonical, non-empty base64 → `lh-blob:img/<sha256 of the bytes>`, the
 *    bytes go to the user's blob store under that key;
 *  - a string that already starts with `lh-blob:` or `lh-raw:` → `lh-raw:` +
 *    the string (an escape, so restoring is lossless);
 *  - anything else (not canonical base64) stays as it is.
 * Restoring reverses it exactly. Base64 never contains `-` or `:`, so the
 * prefixes cannot collide with real image data.
 */
import { createHash } from "node:crypto";

const BLOB = "lh-blob:";
const RAW = "lh-raw:";

export interface ImageRef {
	/** Blob key relative to the user's prefix: `img/<sha256>`. */
	key: string;
	sha256: string;
	mimeType: string;
	width: number | null;
	height: number | null;
	/** The original base64 text. */
	base64: string;
}

export class MissingImageBlobError extends Error {
	constructor(readonly key: string) {
		super(`Image blob is missing: ${key}`);
		this.name = "MissingImageBlobError";
	}
}

type Holder = Record<string, unknown> & { data: string; mimeType: string };

function isHolder(value: Record<string, unknown>): value is Holder {
	return typeof value.data === "string" && typeof value.mimeType === "string";
}

/** Visit every image holder in a parsed JSON value. */
function visit(value: unknown, fn: (holder: Holder) => void): void {
	if (Array.isArray(value)) {
		for (const item of value) visit(item, fn);
		return;
	}
	if (!value || typeof value !== "object") return;
	const object = value as Record<string, unknown>;
	if (isHolder(object)) fn(object);
	for (const child of Object.values(object)) visit(child, fn);
}

function mayHoldImages(text: string): boolean {
	return text.includes("\"mimeType\"");
}

function canonicalBase64(data: string): Buffer | null {
	if (data.length === 0) return null;
	const bytes = Buffer.from(data, "base64");
	return bytes.toString("base64") === data ? bytes : null;
}

const dimension = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) ? value : null);

/** The persisted text of a JSON document and the image blobs it refers to
 * (deduplicated by key). `text` must be JSON.stringify output. */
export function externalizeImages(text: string): { text: string; refs: ImageRef[] } {
	if (!mayHoldImages(text)) return { text, refs: [] };
	const parsed: unknown = JSON.parse(text);
	const refs = new Map<string, ImageRef>();
	let changed = false;
	visit(parsed, (holder) => {
		const data = holder.data;
		if (data.startsWith(BLOB) || data.startsWith(RAW)) {
			holder.data = RAW + data;
			changed = true;
			return;
		}
		const bytes = canonicalBase64(data);
		if (!bytes) return;
		const sha256 = createHash("sha256").update(bytes).digest("hex");
		const key = `img/${sha256}`;
		if (!refs.has(key)) refs.set(key, { key, sha256, mimeType: holder.mimeType, width: dimension(holder.width), height: dimension(holder.height), base64: data });
		holder.data = BLOB + key;
		changed = true;
	});
	return { text: changed ? JSON.stringify(parsed) : text, refs: [...refs.values()] };
}

/** The blob keys a persisted document refers to. */
export function referencedImageKeys(text: string): string[] {
	if (!text.includes(BLOB)) return [];
	const keys = new Set<string>();
	visit(JSON.parse(text), (holder) => {
		if (holder.data.startsWith(BLOB)) keys.add(holder.data.slice(BLOB.length));
	});
	return [...keys];
}

/** The original text of a persisted document. `base64For(key)` returns the
 * blob's base64 text, or undefined when the blob is missing (throws
 * MissingImageBlobError). */
export function internalizeImages(text: string, base64For: (key: string) => string | undefined): string {
	if (!text.includes(BLOB) && !text.includes(RAW)) return text;
	const parsed: unknown = JSON.parse(text);
	let changed = false;
	visit(parsed, (holder) => {
		const data = holder.data;
		if (data.startsWith(BLOB)) {
			const key = data.slice(BLOB.length);
			const base64 = base64For(key);
			if (base64 === undefined) throw new MissingImageBlobError(key);
			holder.data = base64;
			changed = true;
		} else if (data.startsWith(RAW)) {
			holder.data = data.slice(RAW.length);
			changed = true;
		}
	});
	return changed ? JSON.stringify(parsed) : text;
}
