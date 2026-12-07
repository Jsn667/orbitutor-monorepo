/** Current optional learner-source preferences, wired by the server
 * composition root into the #157 policy seam. Mandatory #421 protection
 * stays in fs-shared; do NOT add a whole data/userData denial here. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FileAccessPolicy } from "../agent/tools/file-access.ts";
import { stores } from "../../../../apps/desktop/src/server/hosted/active-stores.ts";
import { isHosted } from "../../../../apps/desktop/src/server/hosted/mode.ts";
import { requireUser } from "../../../../apps/desktop/src/server/hosted/user-context.ts";
import { getLoadedUserData } from "../../../../apps/desktop/src/server/hosted/user-data.ts";

export function expandFolder(folder: string, home: string = os.homedir()): string {
	if (folder === "~") return home;
	if (folder.startsWith("~/")) return path.join(home, folder.slice(2));
	if (!path.isAbsolute(folder)) throw new Error("Invalid file-access folder for this server filesystem");
	return path.resolve(folder);
}

export function fileAccessPolicy(): FileAccessPolicy {
	if (isHosted()) return hostedFileAccessPolicy();
	const result = stores.fileAccessSettingsStore.readFileAccessSettings();
	if (!result.ok) return { restricted: true, folders: [], error: result.error };
	return { restricted: result.settings.restricted, folders: result.settings.folders.map((folder) => expandFolder(folder)) };
}

/** Safe UI diagnostic, no raw JSON/file contents. A corrupt record must
 * not make the restriction toggle appear safely OFF while reads are blocked. */
export function fileAccessConfigurationError(): string | null {
	const result = stores.fileAccessSettingsStore.readFileAccessSettings();
	return result.ok ? null : result.error;
}

/** Hosted mode (WS6): the signed-in user's scratch dir is the only root; the
 * desktop's folder preferences and home do not apply. Throws (so every file
 * tool refuses) without a user context or loaded user data. */
export function hostedFileAccessPolicy(): FileAccessPolicy {
	const { scratchDir } = getLoadedUserData(requireUser().userId);
	fs.mkdirSync(/* turbopackIgnore: true */ scratchDir, { recursive: true });
	return { restricted: false, folders: [], scope: scratchDir };
}
