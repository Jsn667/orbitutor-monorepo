/**
 * The desktop's app identity for the server code a fork helper runs
 * (@orbitutor/server configureAppInfo, which the desktop's boot installs in
 * the app): its package.json version and homepage.
 */
import fs from "node:fs";
import path from "node:path";

export async function configureForkAppInfo(fork: string): Promise<void> {
	const desktop = JSON.parse(
		fs.readFileSync(path.join(fork, "../../apps/desktop/package.json"), "utf8"),
	) as { version: string; homepage: string };
	const { configureAppInfo } = await import(path.join(fork, "src/app-info.ts"));
	configureAppInfo({ version: desktop.version, homepage: desktop.homepage });
}
