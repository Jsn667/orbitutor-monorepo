/** Current optional learner-source preferences, wired by the server
 * composition root into the #157 policy seam. Mandatory #421 protection
 * stays in fs-shared; do NOT add a whole data/userData denial here. */
import os from "node:os";
import path from "node:path";
import type { FileAccessPolicy } from "../agent/tools/file-access.ts";
import { hook } from "../lib/hook.ts";
import { stores } from "./active-stores.ts";

export function expandFolder(folder: string, home: string = os.homedir()): string {
	if (folder === "~") return home;
	if (folder.startsWith("~/")) return path.join(home, folder.slice(2));
	if (!path.isAbsolute(folder)) throw new Error("Invalid file-access folder for this server filesystem");
	return path.resolve(folder);
}

/** The default policy: the folder preferences of the settings record. */
export function desktopFileAccessPolicy(): FileAccessPolicy {
	const result = stores.fileAccessSettingsStore.readFileAccessSettings();
	if (!result.ok) return { restricted: true, folders: [], error: result.error };
	return { restricted: result.settings.restricted, folders: result.settings.folders.map((folder) => expandFolder(folder)) };
}

const policy = hook<() => FileAccessPolicy>("file-access-policy", desktopFileAccessPolicy);

/** Install (or with `undefined` remove) the app's file-access policy
 * (HOOKS.md, group 6), for example a per-user `scope` (pair it with
 * `configureFileScopeRequired`). It may throw: every file tool then refuses. */
export function configureFileAccessPolicy(provider: (() => FileAccessPolicy) | undefined): void {
	policy.set(provider);
}

export function fileAccessPolicy(): FileAccessPolicy {
	return policy.get()();
}

/** Safe UI diagnostic, no raw JSON/file contents. A corrupt record must
 * not make the restriction toggle appear safely OFF while reads are blocked. */
export function fileAccessConfigurationError(): string | null {
	const result = stores.fileAccessSettingsStore.readFileAccessSettings();
	return result.ok ? null : result.error;
}
