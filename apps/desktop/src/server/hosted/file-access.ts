/**
 * Hosted file access (WS6), installed in the server package by hooks.ts
 * (`configureFileAccessPolicy` + `configureFileScopeRequired`,
 * packages/server/HOOKS.md): the signed-in user's scratch dir is the only
 * root; the desktop's folder preferences and home do not apply. Without a
 * user context or loaded user data the policy throws, so every file tool
 * refuses; a policy without a scope is refused too (fail closed).
 */
import fs from "node:fs";
import type { FileAccessPolicy } from "@orbitutor/server/agent/tools/file-access.ts";
import { desktopFileAccessPolicy } from "@orbitutor/server/server/file-access.ts";
import { isHosted } from "./mode.ts";
import { requireUser } from "./user-context.ts";
import { getLoadedUserData } from "./user-data.ts";

export function hostedFileAccessPolicy(): FileAccessPolicy {
	const { scratchDir } = getLoadedUserData(requireUser().userId);
	fs.mkdirSync(/* turbopackIgnore: true */ scratchDir, { recursive: true });
	return { restricted: false, folders: [], scope: scratchDir };
}

/** The policy hooks.ts installs: hosted's scope, else the desktop default. */
export function fileAccessPolicyHook(): FileAccessPolicy {
	return isHosted() ? hostedFileAccessPolicy() : desktopFileAccessPolicy();
}
