#!/usr/bin/env node
/**
 * `npm run dev -w @orbitutor/web`: `next dev` for the web app. Loads
 * .env.local (copy .env.example, or run `npm run dev:web`) when present, without
 * overriding variables already set in the shell, and forces
 * NEXT_MANUAL_SIG_HANDLE=1 (with NEXT_EXIT_TIMEOUT_MS, so the SIGTERM drain
 * can finish under `next dev`).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.join(ROOT, ".env.local");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
else console.warn("No .env.local found; run `npm run dev:web` from the repo root, or copy .env.example to .env.local.");
// The SIGTERM drain (server/shutdown.ts) needs Next not to exit first.
process.env.NEXT_MANUAL_SIG_HANDLE = "1";
// `next dev` SIGKILLs its server process 100 ms after a SIGTERM unless told
// to wait: give the drain up to ORBITUTOR_KILL_TIMEOUT_S (fly.toml's 300).
process.env.NEXT_EXIT_TIMEOUT_MS ??= String((Number(process.env.ORBITUTOR_KILL_TIMEOUT_S) || 300) * 1000);

const child = spawn("next", ["dev", "-H", "localhost", ...process.argv.slice(2)], { cwd: ROOT, stdio: "inherit", env: process.env });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
