import packageJson from "../../package.json" with { type: "json" };
import { configureAppInfo } from "@orbitutor/server/app-info.ts";
import { configureApiRequestPolicy } from "@orbitutor/server/server/api-request-policy.ts";
import { desktopApiRequestPolicy } from "./desktop-access.ts";

/** The desktop's registrations that load no store: its product identity (its
 * package.json) and its API request policy. Part of bootDesktop(); the test
 * setup loads it alone, before a test sets its data-folder environment. */
export function installDesktopBasics(): void {
	configureAppInfo({ version: packageJson.version, homepage: packageJson.homepage });
	configureApiRequestPolicy(desktopApiRequestPolicy);
}
