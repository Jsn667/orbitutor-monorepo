import type { NextConfig } from "next";
import { orbitutorNextConfig } from "@orbitutor/server/next-config";

/**
 * The web app's Next config. Shared needs (native modules, traced runtime
 * files, proxy body limit, standalone output, monorepo roots) come from
 * @orbitutor/server; only web keys are added here.
 */
const shared = orbitutorNextConfig(import.meta.dirname);

/** The build-time e2e flag (server/test-mode.ts): "1" only in a build made by
 * `npm run build:e2e`, "" in every other build. */
export function e2eBuildFlag(env: Readonly<Record<string, string | undefined>> = process.env): "1" | "" {
	return env.ORBITUTOR_E2E_BUILD === "1" ? "1" : "";
}

const nextConfig: NextConfig = {
	...shared,
	// build:e2e only: a separate build output (.next-e2e), so an e2e build
	// never replaces the normal one in .next.
	...(process.env.ORBITUTOR_WEB_DIST_DIR ? { distDir: process.env.ORBITUTOR_WEB_DIST_DIR } : {}),
	env: {
		// Inlined at build time wherever the code reads
		// process.env.ORBITUTOR_E2E_BUILD: "1" only in a build made for the e2e
		// harness. A normal production build has "" there, so the test-only
		// switches (mock sign-in and friends) are dead code in it whatever the
		// runtime environment says (server/test-mode.ts).
		ORBITUTOR_E2E_BUILD: e2eBuildFlag(),
	},
	poweredByHeader: false,
	// The build's type check covers the app only: tsconfig.build.json lists
	// the app's folders, so tests/, e2e/, dev/ and scripts/ stay out (the
	// image's build context has no e2e/ or dev/). `npm run typecheck` still
	// checks them all through tsconfig.json. Next resolves this path from the
	// app folder.
	typescript: { tsconfigPath: "tsconfig.build.json" },
};

export default nextConfig;
