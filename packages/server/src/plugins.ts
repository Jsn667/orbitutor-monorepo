import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { serverResource } from "#server/resources.ts";

/** The Core plugin catalog and packages, read from this package (spike WS20:
 * a stand-in for src/server/plugins.ts + plugin-host.ts). */
export interface CorePluginStatus { id: string; manifest: boolean; backend: "activatable" | "none" | string }

export function corePluginStatuses(): CorePluginStatus[] {
	const ids = JSON.parse(fs.readFileSync(serverResource("core-plugins.json"), "utf8")) as string[];
	// Same sidecar contract as plugin-host.ts: a real file opened by Node's
	// native require, never part of the bundle.
	const sidecar = serverResource("runtime/plugin-loader.cjs");
	const loader = createRequire(sidecar)(sidecar) as { load(filename: string): { activate?: unknown } };
	return ids.map((id) => {
		const dir = serverResource(path.join("core-plugins", id));
		const manifestFile = path.join(/* turbopackIgnore: true */ dir, "manifest.json");
		if (!fs.existsSync(manifestFile)) return { id, manifest: false, backend: "none" };
		const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as { backend?: string };
		if (!manifest.backend) return { id, manifest: true, backend: "none" };
		try {
			const mod = loader.load(path.join(/* turbopackIgnore: true */ dir, manifest.backend));
			return { id, manifest: true, backend: typeof mod.activate === "function" ? "activatable" : "no activate()" };
		} catch (error) {
			return { id, manifest: true, backend: `load failed: ${error instanceof Error ? error.message : String(error)}` };
		}
	});
}
