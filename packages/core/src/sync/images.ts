/**
 * The pictures of a lesson travel as files (ADR 0005, section 1). In a lesson
 * that travels, a picture has its SHA-256 and not its bytes.
 */
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { isImageId } from "./ids.ts";

export interface ImageBytes {
	mimeType: string;
	/** Base64. */
	data: string;
}

/** The types of the pictures that a lesson can have. */
export const IMAGE_TYPES: readonly unknown[] = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/** The SHA-256 of the bytes of a base64 text. It is the id of a picture. */
export function imageIdOf(base64: string): string {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytesToHex(sha256(bytes));
}
/** Null: the text is not base64. */
function goodImageId(base64: string): string | null {
	try {
		return imageIdOf(base64);
	} catch {
		return null;
	}
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const isImage = (value: Json): boolean => value.type === "image" && typeof value.mimeType === "string";
/** A picture with its bytes. A lesson that travels has none, at any place. */
export const hasImageBytes = (value: Json): boolean => isImage(value) && typeof value.data === "string" && value.data !== "";

/** Copies a value and changes each picture block in it. */
function mapImages(value: unknown, change: (image: Json) => Json): unknown {
	if (Array.isArray(value)) return value.map((item) => mapImages(item, change));
	if (!isObject(value)) return value;
	if (isImage(value)) return change(value);
	return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapImages(item, change)]));
}

/** A copy with `sha256` in place of the bytes. `found` gets each picture. Data that is not base64 goes away. */
export function detachImages<T>(value: T, found?: Map<string, ImageBytes>): T {
	return mapImages(value, (image) => {
		if (!hasImageBytes(image)) return image;
		const { data, ...rest } = image;
		const id = goodImageId(data as string);
		if (id === null) return { ...rest, data: "" };
		found?.set(id, { mimeType: String(image.mimeType), data: data as string });
		return { ...rest, sha256: id };
	}) as T;
}

/** The parts of a message where the app saves pictures: the content, and `images` of the details. */
interface MessageParts {
	content?: unknown;
	details?: unknown;
}

/**
 * A copy of a message with the bytes in place of `sha256`. `missing` gets the id
 * of each picture that this device does not have. Its block keeps the `sha256`.
 * `read` gets only ids with 64 hex characters: a tool input or a detail from the
 * other device can have any text at this place. It also gets the type that the
 * message names, because the real type of the bytes can be another one.
 */
export function attachImages<T extends object>(message: T, read: (id: string, mimeType: string) => string | null, missing?: Set<string>): T {
	const attach = (value: unknown) =>
		mapImages(value, (image) => {
			if (!isImageId(image.sha256) || !IMAGE_TYPES.includes(image.mimeType)) return image;
			const data = read(image.sha256, image.mimeType as string);
			if (data === null) {
				missing?.add(image.sha256);
				return image;
			}
			const { sha256: _id, ...rest } = image;
			return { ...rest, data };
		});
	const { content, details } = message as MessageParts;
	return {
		...message,
		...(Array.isArray(content) ? { content: content.map((block) => (isObject(block) && isImage(block) ? attach(block) : block)) } : {}),
		...(isObject(details) && details.images !== undefined ? { details: { ...details, images: attach(details.images) } } : {}),
	};
}
