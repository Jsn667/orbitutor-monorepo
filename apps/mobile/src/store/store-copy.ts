/**
 * A copy of the store file from before the change to a new schema version. It is
 * for a person who repairs a store by hand. The app never reads it. The change
 * is one transaction, so the lessons are safe without the copy too.
 *
 * The copy can have old text of a provider. Thus the next start that opens the
 * new version removes it.
 */
import type { SqlDatabase } from "./sql";

/** The file of the store and the files next to it. A name is only the end of the file name. */
export interface StoreFiles {
	/** Makes a file with the bytes of the store. */
	copyStore(end: string): void;
	rename(end: string, next: string): void;
	/** A file that is not there is no error. */
	remove(end: string): void;
}

export const COPY = ".before-v2";
/** A copy that is not complete. */
export const PART = ".before-v2.part";

const log = (text: string, error: unknown) => console.log(`[local store] ${text}`, error);

function removeAll(files: StoreFiles, ends: readonly string[]): void {
	for (const end of ends) {
		try {
			files.remove(end);
		} catch (error) {
			log("a copy of the store stays until the next start", error);
		}
	}
}

/** Makes the copy. A failure, for example on a full disk, does not stop the change. */
export function saveCopy(db: SqlDatabase, files: StoreFiles): void {
	try {
		files.remove(PART);
		// Moves all data from the WAL file into the file of the store.
		const row = db.first<{ busy: number }>("PRAGMA wal_checkpoint(TRUNCATE)");
		if (Number(row?.busy) !== 0) throw new Error("The store is busy.");
		files.copyStore(PART);
		files.remove(COPY);
		// Only a complete copy gets the name.
		files.rename(PART, COPY);
	} catch (error) {
		log("no copy of the store", error);
		removeAll(files, [PART]);
	}
}

export const removeCopy = (files: StoreFiles): void => removeAll(files, [PART, COPY]);
