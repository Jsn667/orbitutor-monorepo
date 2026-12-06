import * as fs from "node:fs";
import * as path from "node:path";

/** The app's folder inside a standalone payload. When the app sits in a
 * workspace (apps/desktop of the OrbiTutor monorepo), Next traces from the
 * workspace root and nests the app (standalone/apps/desktop/server.js) next
 * to the hoisted standalone/node_modules. Outside a workspace, and after
 * scripts/build-server.mjs wrote its root server.js, the nested folder is
 * still the app; a flat payload is its own app folder. */
export function payloadApp(standalone, root) {
	for (let ancestor = path.dirname(root); ancestor !== path.dirname(ancestor); ancestor = path.dirname(ancestor)) {
		const nested = path.join(standalone, path.relative(ancestor, root));
		if (fs.existsSync(path.join(nested, "server.js"))) return nested;
	}
	return standalone;
}
