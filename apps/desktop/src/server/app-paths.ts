/**
 * The desktop's folders for the server package (`configureAppPaths`,
 * packages/server/src/app-paths.ts): apps/desktop itself, its dev data/
 * folder and its dev auth.json, the values before the shared code moved
 * (the packaged shell sets LH_DATA_DIR and LH_AUTH_FILE, which win).
 *
 * Installed when this module loads, because the package's config.ts reads
 * them while it loads: basics.ts imports it first, and a CLI script that
 * imports a store before calling installDesktopBasics() imports it first.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configureAppPaths, type AppPaths } from "@orbitutor/server/app-paths.ts";

/** apps/desktop (this file is apps/desktop/src/server/app-paths.ts). */
const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export const DESKTOP_APP_PATHS: AppPaths = {
	appRoot: DESKTOP_ROOT,
	dataDir: path.join(/* turbopackIgnore: true */ DESKTOP_ROOT, "data"),
	authFile: path.join(/* turbopackIgnore: true */ DESKTOP_ROOT, "auth.json"),
};

configureAppPaths(DESKTOP_APP_PATHS);
