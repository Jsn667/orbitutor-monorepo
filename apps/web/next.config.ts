import type { NextConfig } from "next";
import { orbitutorNextConfig } from "@orbitutor/server/next-config";

/**
 * The web app (spike WS20). Shared needs (native modules, traced runtime
 * files, proxy body limit, standalone output, monorepo roots, source
 * packages) come from @orbitutor/server; only web keys are added here.
 */
const shared = orbitutorNextConfig(import.meta.dirname);

const nextConfig: NextConfig = {
	...shared,
	// e2e only: a separate build output, so an e2e build never replaces .next
	// (and `next start` of it writes no tracked file; see scripts/e2e-servers.ts).
	...(process.env.ORBITUTOR_WEB_DIST_DIR ? { distDir: process.env.ORBITUTOR_WEB_DIST_DIR } : {}),
	env: {
		// Build-time constant, inlined: "1" only in a build made for the e2e
		// harness. A real production build has "" here, so the test sign-in is
		// dead code there whatever the runtime env says (server/auth-mode.ts).
		ORBITUTOR_E2E_BUILD: process.env.ORBITUTOR_E2E_BUILD === "1" ? "1" : "",
	},
	poweredByHeader: false,
};

export default nextConfig;
