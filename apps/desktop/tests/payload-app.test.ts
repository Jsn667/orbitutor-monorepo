/** The app folder inside a standalone payload: flat (a single-repo checkout) or nested (the monorepo). */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { it } from "node:test";
import { payloadApp } from "../scripts/lib/payload-app.mjs";

function payload(files: string[]) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-payload-app-"));
	const app = path.join(root, "apps", "desktop");
	const standalone = path.join(app, ".next", "standalone");
	for (const file of files) {
		fs.mkdirSync(path.dirname(path.join(standalone, file)), { recursive: true });
		fs.writeFileSync(path.join(standalone, file), "// fixture");
	}
	return { root, app, standalone };
}

it("a flat payload is its own app folder", () => {
	const { root, app, standalone } = payload(["server.js"]);
	try { assert.equal(payloadApp(standalone, app), standalone); } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it("a monorepo payload nests the app under its workspace path", () => {
	const { root, app, standalone } = payload([path.join("apps", "desktop", "server.js")]);
	try { assert.equal(payloadApp(standalone, app), path.join(standalone, "apps", "desktop")); } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it("still finds the nested app after build-server wrote the root server.js", () => {
	const { root, app, standalone } = payload(["server.js", path.join("apps", "desktop", "server.js")]);
	try { assert.equal(payloadApp(standalone, app), path.join(standalone, "apps", "desktop")); } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
