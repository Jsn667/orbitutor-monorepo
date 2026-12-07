/**
 * The desktop's boot (restructure stream C): everything the desktop installs
 * into the shared packages so they behave as the desktop app. Idempotent; run
 * by instrumentation.ts in every server process, and by the desktop test
 * setup (tests/helpers/desktop-boot.ts).
 */
import packageJson from "../../package.json" with { type: "json" };
import { configureAppInfo } from "@orbitutor/server/app-info.ts";

export function bootDesktop(): void {
	configureAppInfo({ version: packageJson.version, homepage: packageJson.homepage });
}
