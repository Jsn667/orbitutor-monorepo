#!/usr/bin/env node
/**
 * `npm run dev:hosted`: `next dev` in hosted mode. Loads .env.hosted.local
 * (copy .env.hosted.example) when present, without overriding variables
 * already set in the shell, and forces ORBITUTOR_HOSTED=1 and
 * NEXT_MANUAL_SIG_HANDLE=1.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.join(ROOT, ".env.hosted.local");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
else console.warn("No .env.hosted.local found; copy .env.hosted.example to configure hosted mode.");
process.env.ORBITUTOR_HOSTED = "1";
// The SIGTERM drain (src/server/hosted/shutdown.ts) needs Next not to exit first.
process.env.NEXT_MANUAL_SIG_HANDLE = "1";

const child = spawn("next", ["dev", "-H", "localhost", ...process.argv.slice(2)], { cwd: ROOT, stdio: "inherit", env: process.env });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
