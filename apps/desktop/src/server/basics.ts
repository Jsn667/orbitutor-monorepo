// First: the desktop's folders, installed when app-paths.ts loads (the
// server package's config.ts reads them while it loads).
import { DESKTOP_APP_PATHS } from "./app-paths.ts";
import packageJson from "../../package.json" with { type: "json" };
import { configureAppInfo } from "@orbitutor/server/app-info.ts";
import { configureAppPaths } from "@orbitutor/server/app-paths.ts";
import { configureApiRequestPolicy, configureApiTrustedClient } from "@orbitutor/server/server/api-request-policy.ts";
import { desktopApiRequestRefusal, desktopTrustedClient } from "./desktop-access.ts";

/** The desktop's registrations that load no store: its product identity (its
 * package.json), its folders (app-paths.ts) and its API request policy. Run
 * first at boot (before bootDesktop); the test setup loads it before a test
 * sets its data folder. */
export function installDesktopBasics(): void {
	configureAppInfo({ version: packageJson.version, homepage: packageJson.homepage });
	configureAppPaths(DESKTOP_APP_PATHS);
	configureApiRequestPolicy(desktopApiRequestRefusal);
	configureApiTrustedClient(desktopTrustedClient);
}
