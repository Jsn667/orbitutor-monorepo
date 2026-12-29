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
	/**
	 * Removes the files that no lesson and no version in the Trash uses, after the
	 * transaction. Give it only the ids that a lesson does not have any more.
	 */
	removeUnused(ids: readonly string[]): void;
}

const isImageType = (type: string): type is ImageType =>
	(IMAGE_TYPES as readonly string[]).includes(type);

/** The rows of one read. A row of the Trash is a complete version, which can have many megabytes. */
const PARTS = { messages: 20, lesson_trash: 1, other_texts: 20 };

export function createPictures(db: SqlDatabase, files: ImageFiles): Pictures {
	/**
	 * All ids that a lesson, a version in the Trash or another text of a message
	 * uses. It reads each text one time for all ids, because another device can
	 * send thousands of ids. A wrong match keeps a file, and that loses nothing.
	 */
	function readUsedIds(): Set<string> {
		const used = new Set(
			db
				.all<{ id: string }>("SELECT DISTINCT snapshot_id AS id FROM image_snapshots")
				.map(({ id }) => id),
		);
		for (const [table, part] of Object.entries(PARTS)) {
			let last = 0;
			// Some rows at a time: all texts together can be too large for the memory.
			for (;;) {
				const found = db.all<{ id: number; json: string }>(
					`SELECT rowid AS id, json FROM ${table} WHERE rowid > ?
					 AND (instr(json, '"sha256"') > 0 OR instr(json, '"imageSnapshots"') > 0)
					 ORDER BY rowid LIMIT ${part}`,
					last,
				);
				for (const { json } of found)
					for (const [, id] of json.matchAll(/"([a-f0-9]{64})"/g)) used.add(id!);
				if (found.length < part) break;
				last = Number(found.at(-1)!.id);
			}
		}
		return used;
	}
	/** One read for all lessons of a transaction: the ids stay until the next write. */
	let known: { changes: number; ids: Set<string> } | null = null;
	function usedIds(): Set<string> {
		const changes = Number(db.first<{ n: number }>("SELECT total_changes() AS n")!.n);
		if (known?.changes !== changes) known = { changes, ids: readUsedIds() };
		return known.ids;
	}

	function removeFiles(id: string, stays: (error: unknown) => void): void {
		for (const type of IMAGE_TYPES) {
			try {
				files.remove(imageFileName(id, type));
			} catch (error) {
				stays(error);
			}
		}
	}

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
				// The lessons are saved. A file that stays uses only some space.
				const stays = (error: unknown) => console.log("[local store] a picture file stays", error);
				try {
					const used = usedIds();
					for (const id of new Set(ids)) if (!used.has(id)) removeFiles(id, stays);
				} catch (error) {
					stays(error);
				}
			});
		},
	};
}
