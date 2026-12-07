/**
 * What hosted mode accepts as an upload (WS6): one list shared by the client
 * (choosing the content type it presigns with) and the server (presign
 * checks, finalize's magic-byte check). Pure: no Node or DOM imports.
 *
 * Text types follow the notes import list (lib/notes-import-limits.ts), so
 * every file "Extract files" takes can be uploaded; the rest are the PDF and
 * image types the read / pdf tools open.
 */

/** Largest single upload, matching the notes import's 25 MB cap. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export type UploadKind = "pdf" | "image" | "text";

interface UploadType { mime: string; kind: UploadKind; extensions: readonly string[] }

export const UPLOAD_TYPES: readonly UploadType[] = [
	{ mime: "application/pdf", kind: "pdf", extensions: ["pdf"] },
	{ mime: "image/png", kind: "image", extensions: ["png"] },
	{ mime: "image/jpeg", kind: "image", extensions: ["jpg", "jpeg"] },
	{ mime: "image/gif", kind: "image", extensions: ["gif"] },
	{ mime: "image/webp", kind: "image", extensions: ["webp"] },
	{ mime: "text/markdown", kind: "text", extensions: ["md", "markdown"] },
	{ mime: "text/plain", kind: "text", extensions: ["txt", "rst", "org", "adoc", "tex"] },
];

const extensionOf = (name: string) => /\.([^./\\]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";

/** The accepted type for a file name, by extension. Undefined when refused. */
export function uploadTypeForName(name: string): UploadType | undefined {
	const extension = extensionOf(name);
	return UPLOAD_TYPES.find((type) => type.extensions.includes(extension));
}

/** True when `mime` is accepted for `name` (the extension and type agree). */
export function isAcceptedUpload(name: string, mime: string): boolean {
	return uploadTypeForName(name)?.mime === mime;
}

/** The `accept` attribute for a hosted file picker. */
export const UPLOAD_ACCEPT = UPLOAD_TYPES.flatMap((type) => type.extensions.map((extension) => `.${extension}`)).join(",");

/** A safe display/file name: one path segment, no control characters,
 * at most 255 UTF-8 bytes. */
export function validUploadName(name: string): boolean {
	return typeof name === "string" && name.length > 0 && name !== "." && name !== ".."
		&& !/[/\\\u0000-\u001f\u007f]/.test(name) && new TextEncoder().encode(name).byteLength <= 255;
}

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0) =>
	bytes.length >= offset + signature.length && signature.every((byte, i) => bytes[offset + i] === byte);

/** Whether the bytes are what `mime` claims (magic bytes; text must be NUL-free
 * UTF-8). */
export function bytesMatchMime(bytes: Uint8Array, mime: string): boolean {
	switch (mime) {
		case "application/pdf": return startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
		case "image/png": return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		case "image/jpeg": return startsWith(bytes, [0xff, 0xd8, 0xff]);
		case "image/gif": return startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
		case "image/webp": return startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8);
		case "text/plain":
		case "text/markdown": {
			if (bytes.includes(0)) return false;
			try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); return true; }
			catch { return false; }
		}
		default: return false;
	}
}
