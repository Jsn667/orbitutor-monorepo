/**
 * The web app's identity and folders for the server package
 * (`configureAppInfo`, `configureAppPaths`), installed by `installWebApp()`
 * first at boot (instrumentation.ts): the package's config.ts reads the
 * folders while it loads, so this module imports nothing that reaches it.
 *
 * - Version: this app's package.json (restructure: the web app reports the
 *   product version; it starts equal to the desktop's).
 * - Folders: this app's own folder. Machine-local data (`LH_DATA_DIR`, set in
 *   every deployment and local run) wins; keys are per user in Postgres, so
 *   the auth file is never read here.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configureAppInfo, type AppInfo } from "@orbitutor/server/app-info.ts";
import { configureAppPaths, type AppPaths } from "@orbitutor/server/app-paths.ts";
import packageJson from "../package.json" with { type: "json" };

/** apps/web (this file is apps/web/server/app.ts). */
const APP_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const WEB_APP_INFO: AppInfo = { version: packageJson.version, homepage: packageJson.homepage };

export const WEB_APP_PATHS: AppPaths = {
	appRoot: APP_ROOT,
	dataDir: path.join(/* turbopackIgnore: true */ APP_ROOT, "data"),
	authFile: path.join(/* turbopackIgnore: true */ APP_ROOT, "auth.json"),
};

/** Install the web app's identity and folders (idempotent). */
export function installWebApp(): void {
	configureAppInfo(WEB_APP_INFO);
	configureAppPaths(WEB_APP_PATHS);
}
