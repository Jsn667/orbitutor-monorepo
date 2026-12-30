/**
 * The pictures that a phone sent before their lesson (ADR 0005, section 1):
 * `<dataDir>/sync/pictures/<sha256>`. A lesson takes its pictures from here. A
 * picture that no lesson took goes away after one day.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { detectSupportedImageMimeType } from "../agent/image-processing/mime.mjs";
import { checkImageDimensions } from "../agent/tools/learner-image-dimensions.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { SYNC_DIR } from "./sync-files.ts";

const MB = 1024 * 1024;
export const PICTURE_LIMITS = Object.freeze({
	/** One picture. */
	bytes: 2 * MB,
	/** All pictures that wait for a lesson. */
	allBytes: 200 * MB,
	all: 5_000,
	keptMs: 24 * 60 * 60 * 1000,
});
const PICTURES_DIR = path.join(/* turbopackIgnore: true */ SYNC_DIR, "pictures");
/** The types that a lesson can have. */
const TYPES: readonly (string | null)[] = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export const isPictureId = (id: string): boolean => /^[0-9a-f]{64}$/.test(id);
function pictureFile(id: string): string {
	if (!isPictureId(id)) throw new Error("Invalid picture id");
	return path.join(/* turbopackIgnore: true */ PICTURES_DIR, id);
}
/** The real type of the bytes, or null when a lesson cannot have them. */
export function pictureType(bytes: Uint8Array): string | null {
	const type = detectSupportedImageMimeType(bytes);
	return TYPES.includes(type) ? type : null;
}

/** The size of a picture in pixels, from its first bytes. Null: it is too large, also when its file is small, or it is damaged. */
export function pictureSize(bytes: Uint8Array, type: string): { width: number; height: number } | null {
	try {
		return checkImageDimensions(bytes, type);
	} catch {
		return null;
	}
}

/** The files that wait, each with its size. The old ones go away. */
function waiting(now: number): Map<string, number> {
	const out = new Map<string, number>();
	let names: string[];
	try {
		names = fs.readdirSync(/* turbopackIgnore: true */ PICTURES_DIR);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return out;
		throw error;
	}
	for (const name of names) {
		const file = path.join(/* turbopackIgnore: true */ PICTURES_DIR, name);
		const stat = fs.statSync(file, { throwIfNoEntry: false });
		if (!stat) continue;
		// A time in the future is a wrong clock. Then the picture stays one more day at most.
		if (Math.abs(now - stat.mtimeMs) > PICTURE_LIMITS.keptMs || !isPictureId(name)) fs.rmSync(file, { force: true });
		else out.set(name, stat.size);
	}
	return out;
}
export const cleanPictures = (now = Date.now()): void => void waiting(now);

export type PictureAnswer = "ok" | "bad-hash" | "bad-type" | "too-large" | "full";
/** Saves a picture until its lesson arrives. The same picture two times is one file. */
export function savePicture(id: string, bytes: Uint8Array, now = Date.now()): PictureAnswer {
	if (bytes.length > PICTURE_LIMITS.bytes) return "too-large";
	if (createHash("sha256").update(bytes).digest("hex") !== id) return "bad-hash";
	const type = pictureType(bytes);
	if (!type || !pictureSize(bytes, type)) return "bad-type";
	const known = waiting(now);
	if (known.has(id)) return "ok";
	const size = [...known.values()].reduce((sum, item) => sum + item, 0);
	if (known.size >= PICTURE_LIMITS.all || size + bytes.length > PICTURE_LIMITS.allBytes) return "full";
	fs.mkdirSync(/* turbopackIgnore: true */ PICTURES_DIR, { recursive: true, mode: 0o700 });
	writeFileAtomicSync(pictureFile(id), [bytes], { mode: 0o600 });
	return "ok";
}

/** The bytes of a waiting picture in base64. Null: it is not here, it is damaged, or its real type is not `mimeType`. */
export function readPicture(id: string, mimeType: string): string | null {
	let bytes: Buffer;
	try {
		bytes = fs.readFileSync(/* turbopackIgnore: true */ pictureFile(id));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
	const isGood = pictureType(bytes) === mimeType && createHash("sha256").update(bytes).digest("hex") === id;
	return isGood ? bytes.toString("base64") : null;
}
/** The lesson has the picture now. */
export const removePicture = (id: string): void => fs.rmSync(pictureFile(id), { force: true });
