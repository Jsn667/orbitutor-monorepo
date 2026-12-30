/**
 * The id of the data folder (ADR 0005, section 1): `<dataDir>/sync/folder.json`.
 * A phone knows the computer by it. With another folder, the phone starts again
 * and asks the learner.
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { SYNC_DIR } from "./sync-files.ts";

const FOLDER_FILE = path.join(/* turbopackIgnore: true */ SYNC_DIR, "folder.json");

/** Throws when the disk refuses the read. A new id at this moment would look like another folder. */
export function dataFolderId(): string {
	try {
		const saved = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ FOLDER_FILE, "utf8")) as { id?: unknown } | null;
		if (typeof saved?.id === "string" && /^[0-9a-f-]{36}$/.test(saved.id)) return saved.id;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
	}
	const id: string = randomUUID();
	fs.mkdirSync(/* turbopackIgnore: true */ SYNC_DIR, { recursive: true, mode: 0o700 });
	writeFileAtomicSync(FOLDER_FILE, JSON.stringify({ id }), { mode: 0o600 });
	return id;
}
