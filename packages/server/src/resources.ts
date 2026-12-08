import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * This package's folder at runtime. Files the server opens by path (worker
 * scripts, the plugin loader sidecar, the built Core plugins) resolve from
 * here, never from process.cwd(): each app that serves these routes (desktop,
 * web) runs with its own cwd. Turbopack keeps import.meta.url pointing at the
 * source file's location under the tracing root, also in the standalone
 * output, so this is <root>/packages/server there too.
 */
export const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** An absolute path to a file shipped in this package. The turbopackIgnore
 * keeps the bundler from resolving it at build time; the files are traced
 * through the config helper's includes (next-config.ts). */
export function serverResource(relative: string): string {
	return path.join(/* turbopackIgnore: true */ SERVER_ROOT, relative);
}
