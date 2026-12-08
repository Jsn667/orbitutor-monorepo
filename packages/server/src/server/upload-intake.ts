/**
 * Files that arrive as uploads instead of request bodies (HOOKS.md,
 * group 5). An app whose proxy must not carry large multipart bodies
 * uploads files first (presign → PUT → finalize) and installs a reader for
 * them; POST /api/graph/import then takes JSON `{uploads: [{uploadId,
 * path}]}` instead of multipart form data.
 *
 * Default (the desktop): no reader; the import route reads multipart form data.
 */
import { hook } from "../lib/hook.ts";

export interface UploadedFile {
	name: string;
	bytes: Uint8Array;
}

/** The caller's ready uploads, in order, with verified bytes: "unknown" if
 * any id is not one of the caller's ready uploads, "too-big" when their
 * sizes add up to more than `maxTotalBytes`. */
export type UploadReader = (uploadIds: readonly string[], maxTotalBytes: number) => Promise<UploadedFile[] | "unknown" | "too-big">;

export interface UploadIntake {
	/** The reader for this request, or undefined (multipart bodies). */
	reader(): UploadReader | undefined;
}

export const desktopUploadIntake: UploadIntake = { reader: () => undefined };

const intake = hook<UploadIntake>("upload-intake", desktopUploadIntake);

/** Install (or with `undefined` remove) the app's upload intake. */
export function configureUploadIntake(value: UploadIntake | undefined): void {
	intake.set(value);
}

/** The installed upload reader for this request, if any. */
export function uploadReader(): UploadReader | undefined {
	return intake.get().reader();
}
