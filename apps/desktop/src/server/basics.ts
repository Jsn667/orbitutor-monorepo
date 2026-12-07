import packageJson from "../../package.json" with { type: "json" };
import { configureAppInfo } from "@orbitutor/server/app-info.ts";
import { configureApiRequestPolicy, configureApiTrustedClient } from "@orbitutor/server/server/api-request-policy.ts";
import { desktopApiRequestRefusal, desktopTrustedClient } from "./desktop-access.ts";

/** The desktop's registrations that load no store: its product identity (its
 * package.json) and its API request policy. Run first at boot (before the
 * hosted hooks, which replace the policy in hosted mode, and before
 * bootDesktop); the test setup loads it before a test sets its data folder. */
export function installDesktopBasics(): void {
	configureAppInfo({ version: packageJson.version, homepage: packageJson.homepage });
	configureApiRequestPolicy(desktopApiRequestRefusal);
	configureApiTrustedClient(desktopTrustedClient);
}
