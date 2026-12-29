/** A real database with schema version 1. `make-store-v1.ts` says how it was made. */
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";

/** This mark is in each provider text of the fixture. */
export const RAW = "RAWPROVIDERTEXT";
export const PNG = "iVBORw0KGgo=";
export const V1_LESSON = "chat_mwt3tqcw_00000000";

/** Writes the database to `file`. */
export function writeStoreV1(file: string): void {
	fs.writeFileSync(
		file,
		gunzipSync(fs.readFileSync(path.join(__dirname, "../fixtures/store-v1.db.gz"))),
	);
}
