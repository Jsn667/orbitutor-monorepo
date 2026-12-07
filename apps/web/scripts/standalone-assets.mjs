#!/usr/bin/env node
/**
 * After `next build`: copy the static assets into the standalone server
 * (Next leaves this copy to the deployer; docs: output "standalone").
 * Uses ORBITUTOR_WEB_DIST_DIR like next.config.ts (default .next).
 */
import fs from "node:fs";
import path from "node:path";

const WEB = path.resolve(import.meta.dirname, "..");
const dist = process.env.ORBITUTOR_WEB_DIST_DIR || ".next";
const server = path.join(WEB, dist, "standalone", "apps", "web");
fs.cpSync(path.join(WEB, dist, "static"), path.join(server, dist, "static"), { recursive: true });
if (fs.existsSync(path.join(WEB, "public"))) fs.cpSync(path.join(WEB, "public"), path.join(server, "public"), { recursive: true });
console.log(`[standalone-assets] static copied into ${path.relative(WEB, server)}`);
