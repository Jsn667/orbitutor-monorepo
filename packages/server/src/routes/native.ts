import { Resvg } from "@resvg/resvg-js";
import { corePluginStatuses } from "#server/plugins.ts";
import { RESIZE_WORKER, resizeImageInWorker } from "#server/agent/image-processing/resize.ts";
import { SERVER_ROOT } from "#server/resources.ts";

/** GET /api/runtime-check (spike): every runtime-path risk in one answer —
 * a native binding (resvg), Photon's WASM in an unbundled worker resolved
 * from this package, the plugin loader sidecar and the Core plugin packages. */
export async function GET(): Promise<Response> {
	const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"><rect width="64" height="48" fill="#3b82f6"/></svg>';
	const png = new Resvg(svg).render().asPng();
	const resized = await resizeImageInWorker(RESIZE_WORKER, new Uint8Array(png), "image/png", { maxWidth: 16, maxHeight: 16 });
	return Response.json({
		cwd: process.cwd(),
		serverRoot: SERVER_ROOT,
		resvg: { bytes: png.length },
		photonWorker: resized ? { width: resized.width, height: resized.height, wasResized: resized.wasResized } : null,
		plugins: corePluginStatuses(),
	});
}
