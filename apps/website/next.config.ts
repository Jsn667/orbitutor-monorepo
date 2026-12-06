import path from "node:path";
import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

const nextConfig: NextConfig = {
	// The monorepo root holds the hoisted node_modules.
	outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
	poweredByHeader: false,
};

export default nextConfig;

initOpenNextCloudflareForDev();
