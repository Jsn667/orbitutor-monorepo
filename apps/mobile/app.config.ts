/**
 * The app config: app.json, plus the git commit of the build in
 * `extra.commit` (issue 21 slice A). Each timing result keeps the commit,
 * so the results of two builds never mix. "-dirty" marks a build with
 * changed files.
 *
 * The iOS build number (CFBundleVersion) is the number of commits on the
 * branch, so each build of a newer master has a higher number. App Store
 * Connect refuses a second upload with the same build number. To upload
 * a second build of the same commit, set IOS_BUILD_NUMBER to a higher
 * number. The version (CFBundleShortVersionString) is `version` in
 * app.json, which release-please changes (docs/RELEASES.md).
 */
import { execFileSync } from "node:child_process";
import type { ConfigContext, ExpoConfig } from "expo/config";

function commit(): string {
	try {
		const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: __dirname })
			.toString()
			.trim();
		const dirty =
			execFileSync("git", ["status", "--porcelain"], { cwd: __dirname }).toString().trim() !== "";
		return dirty ? `${sha}-dirty` : sha;
	} catch {
		return "unknown";
	}
}

export function buildNumber(env: Record<string, string | undefined> = process.env): string {
	const override = env.IOS_BUILD_NUMBER?.trim();
	if (override) {
		if (!/^[1-9]\d*$/.test(override))
			throw new Error(`IOS_BUILD_NUMBER must be a positive whole number, not "${override}".`);
		return override;
	}
	try {
		return execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: __dirname })
			.toString()
			.trim();
	} catch {
		return "1";
	}
}

export default ({ config }: ConfigContext): ExpoConfig =>
	({
		...config,
		ios: { ...config.ios, buildNumber: buildNumber() },
		extra: { ...config.extra, commit: commit() },
	}) as ExpoConfig;
