import { readFileSync } from "node:fs";
import type { NextConfig } from "next";
import { orbitutorNextConfig } from "@orbitutor/server/next-config";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string; homepage: string };

/**
 * The desktop app's Next config. Everything an app serving @orbitutor/server
 * needs (native and runtime-loaded packages, the tracing of files opened by
 * path, the data/secret trace exclusions, the proxy body limit, the
 * standalone output the Electron shell spawns, the monorepo roots) comes from
 * the shared helper; only desktop keys are added here.
 */
const nextConfig: NextConfig = {
	...orbitutorNextConfig(import.meta.dirname),
	// Hosted e2e: two `next dev` instances from one checkout need separate dist
	// dirs (`next dev` locks <distDir>/dev). Unset (desktop, builds): ".next".
	...(process.env.ORBITUTOR_NEXT_DIST_DIR ? { distDir: process.env.ORBITUTOR_NEXT_DIST_DIR } : {}),
	// Public build metadata only; no new runtime Electron version API.
	env: { LH_VERSION: pkg.version, LH_HOMEPAGE: pkg.homepage },
};

export default nextConfig;
