/**
 * The pictures of the lessons and of the Trash (ADR 0005). A picture is a file
 * with the SHA-256 of its bytes as its name. A lesson from another device has
 * only this id in its messages.
 */
import { imageFileName, IMAGE_TYPES, isImageId, sha256OfBase64 } from "./image-files";
import type { ImageFiles, ImageType } from "./image-files";
import type { SqlDatabase } from "./sql";

export interface Pictures {
	/** The base64 bytes, or null when this phone does not have the picture. */
	read(id: string): string | null;
	/** Saves the bytes of a picture that arrived in a sync. False: they are not this picture. */
	save(id: string, mimeType: string, base64: string): boolean;
	/** The ids of the pictures in a saved text. */
	idsIn(json: string): string[];
	/** Removes the files that no lesson and no version in the Trash uses, after the transaction. */
	removeUnused(ids: readonly string[]): void;
}

const isImageType = (type: string): type is ImageType =>
	(IMAGE_TYPES as readonly string[]).includes(type);

export function createPictures(db: SqlDatabase, files: ImageFiles): Pictures {
	/** Each text that can name a picture. A wrong match keeps a file, and that loses nothing. */
	const isUsed = (id: string): boolean =>
		db.first(
			`SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM image_snapshots WHERE snapshot_id = ?)
			 OR EXISTS (SELECT 1 FROM messages WHERE instr(json, ?) > 0)
			 OR EXISTS (SELECT 1 FROM lesson_trash WHERE instr(json, ?) > 0)`,
			id,
			id,
			id,
		) !== null;

	return {
		read(id) {
			if (!isImageId(id)) return null;
			for (const type of IMAGE_TYPES) {
				const data = files.read(imageFileName(id, type));
				if (data !== null) return data;
			}
			return null;
		},
		save(id, mimeType, base64) {
			if (!isImageId(id) || !isImageType(mimeType)) return false;
			try {
				if (sha256OfBase64(base64) !== id) return false;
			} catch {
				return false; // the text is not base64
			}
			files.write(imageFileName(id, mimeType), base64);
			return true;
		},
		idsIn: (json) => [
			...new Set([...json.matchAll(/"sha256":"([a-f0-9]{64})"/g)].map((match) => match[1]!)),
		],
		removeUnused(ids) {
			if (ids.length === 0) return;
			db.afterCommit(() => {
				for (const id of new Set(ids)) {
					try {
						if (isUsed(id)) continue;
						for (const type of IMAGE_TYPES) files.remove(imageFileName(id, type));
					} catch (error) {
						// The lessons are saved. A file that stays uses only some space.
						console.log("[local store] a picture file stays", error);
					}
				}
			});
		},
	};
}
