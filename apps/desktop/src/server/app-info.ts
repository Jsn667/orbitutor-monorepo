import packageJson from "../../package.json" with { type: "json" };
import { configureAppInfo } from "@orbitutor/server/app-info.ts";

/** The desktop's product identity (its package.json) for the shared packages.
 * Imports nothing else, so the test setup can load it before a test sets its
 * data-folder environment. */
export function configureDesktopAppInfo(): void {
	configureAppInfo({ version: packageJson.version, homepage: packageJson.homepage });
}
