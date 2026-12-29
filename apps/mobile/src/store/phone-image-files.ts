/**
 * The phone's files, through the sync File API of `expo-file-system`: the image
 * folder `<documents>/local-store/images/`, and the file of the store.
 */
import { Directory, File, Paths } from "expo-file-system";

import type { ImageFiles } from "./image-files";
import type { StoreFiles } from "./store-copy";

export function phoneImageFiles(): ImageFiles {
	const folder = new Directory(Paths.document, "local-store", "images");
	return {
		write(name, base64) {
			if (!folder.exists) folder.create({ intermediates: true, idempotent: true });
			const file = new File(folder, name);
			if (!file.exists) file.create();
			file.writeSync(base64, { encoding: "base64" });
		},
		read(name) {
			const file = new File(folder, name);
			return file.exists ? file.base64Sync() : null;
		},
		remove(name) {
			const file = new File(folder, name);
			if (file.exists) file.delete();
		},
	};
}

/** The files next to the store. `expo-sqlite` keeps its databases in `<documents>/SQLite/`. */
export function phoneStoreFiles(name: string): StoreFiles {
	const file = (end: string) => new File(Paths.document, "SQLite", name + end);
	return {
		// On an iPhone this is a clone: it needs almost no time and no space (APFS).
		copyStore: (end) => file("").copySync(file(end)),
		rename: (end, next) => file(end).rename(name + next),
		remove(end) {
			const found = file(end);
			if (found.exists) found.delete();
		},
	};
}
