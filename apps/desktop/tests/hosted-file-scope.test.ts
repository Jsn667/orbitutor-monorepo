/**
 * Hosted file scope (web app WS6): in hosted mode the learner file tools
 * read only the signed-in user's scratch dir. `/etc/passwd`, `..`, symlinks
 * that leave the scratch dir, and the server's home are refused; without a
 * user context nothing is readable. Desktop resolution is covered by
 * fs-tools.test.ts and file-access.test.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import type { AgentTool } from "@earendil-works/pi-agent-core";

const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-scope-")));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(path.join(process.env.HOME, "home-secret.txt"), "server home file");
const outside = path.join(directory, "outside");
fs.mkdirSync(outside);
fs.writeFileSync(path.join(outside, "secret.txt"), "outside the scratch dir");

await import("./helpers/hosted-hooks.ts"); // first: the server package hooks (src/server/hosted/hooks.ts)
const { setFileAccessPolicy } = await import("@orbitutor/server/agent/tools/file-access.ts");
const { resolveSourcePath } = await import("@orbitutor/server/agent/tools/fs-shared.ts");
const { readTool } = await import("@orbitutor/server/agent/tools/read.ts");
const { lsTool } = await import("@orbitutor/server/agent/tools/ls.ts");
const { grepTool } = await import("@orbitutor/server/agent/tools/grep.ts");
const { fileAccessPolicy } = await import("@orbitutor/server/server/file-access.ts");
const { runAsUser } = await import("../src/server/hosted/user-context.ts");
const { registerUserData, unregisterUserData } = await import("../src/server/hosted/user-data.ts");
const { desktopStores } = await import("../src/server/hosted/active-stores.ts");

const scratch = path.join(directory, "scratch", "user-a");
const ctx = { userId: "user-a", sessionId: "s-a", epoch: 1 };

async function run(tool: AgentTool<any>, params: unknown): Promise<string> {
	const result = await runAsUser(ctx, () => tool.execute!("c", params));
	const first = result.content[0] as { type: string; text: string };
	return first.text;
}
const asUser = <T>(fn: () => T) => runAsUser(ctx, fn);

before(() => {
	fs.mkdirSync(path.join(scratch, "uploads", "u_1"), { recursive: true });
	fs.writeFileSync(path.join(scratch, "uploads", "u_1", "notes.md"), "Eigenvalues are scaling factors\n");
	fs.symlinkSync(path.join(outside, "secret.txt"), path.join(scratch, "uploads", "escape.txt"));
	fs.symlinkSync(outside, path.join(scratch, "uploads", "escape-dir"));
	setFileAccessPolicy(fileAccessPolicy);
});
afterEach(() => {
	delete process.env.ORBITUTOR_HOSTED;
	unregisterUserData("user-a");
});
after(() => fs.rmSync(directory, { recursive: true, force: true }));

function hosted() {
	process.env.ORBITUTOR_HOSTED = "1";
	registerUserData("user-a", { stores: desktopStores, scratchDir: scratch, flush: async () => {}, dispose: async () => {} });
}

describe("hosted file scope", () => {
	it("reads files in the user's scratch dir by ~/, relative and absolute paths", async () => {
		hosted();
		assert.match(await run(readTool, { path: "~/uploads/u_1/notes.md" }), /Eigenvalues/);
		assert.match(await run(readTool, { path: "uploads/u_1/notes.md" }), /Eigenvalues/);
		assert.match(await run(readTool, { path: path.join(scratch, "uploads", "u_1", "notes.md") }), /Eigenvalues/);
		assert.match(await run(lsTool, {}), /uploads\//);
		assert.match(await run(grepTool, { pattern: "Eigen" }), /notes\.md/);
	});

	it("refuses /etc/passwd and other absolute paths outside the scratch dir", async () => {
		hosted();
		for (const p of ["/etc/passwd", path.join(outside, "secret.txt"), "/"]) {
			await assert.rejects(asUser(() => readTool.execute!("c", { path: p })), /outside your files/, p);
		}
	});

	it("refuses .. segments, even when they would land inside the scratch dir", async () => {
		hosted();
		for (const p of ["../outside/secret.txt", "~/../outside/secret.txt", "uploads/../uploads/u_1/notes.md", "uploads/u_1/..", `${scratch}/../user-b/x`]) {
			assert.throws(() => asUser(() => resolveSourcePath(p)), /outside your files/, p);
		}
	});

	it("refuses symlinks that lead out of the scratch dir", async () => {
		hosted();
		await assert.rejects(asUser(() => readTool.execute!("c", { path: "~/uploads/escape.txt" })), /outside your files/);
		assert.throws(() => asUser(() => resolveSourcePath("~/uploads/escape-dir/secret.txt")), /outside your files/);
		const listing = await run(grepTool, { pattern: "outside the scratch" });
		assert.doesNotMatch(listing, /secret/);
	});

	it("never reads the server's home directory", async () => {
		hosted();
		assert.throws(() => asUser(() => resolveSourcePath(path.join(process.env.HOME!, "home-secret.txt"))), /outside your files/);
		assert.equal(asUser(() => resolveSourcePath("~")), fs.realpathSync(scratch));
		assert.equal(asUser(() => resolveSourcePath()), fs.realpathSync(scratch));
	});

	it("refuses a scope that contains the server's home directory", () => {
		hosted();
		unregisterUserData("user-a");
		registerUserData("user-a", { stores: desktopStores, scratchDir: directory, flush: async () => {}, dispose: async () => {} });
		assert.throws(() => asUser(() => resolveSourcePath("~/x")), /contains the server home directory/);
	});

	it("fails closed without a user context, without loaded data, or without the seam", async () => {
		hosted();
		assert.throws(() => resolveSourcePath("~/uploads/u_1/notes.md"), /File-access configuration error/);
		unregisterUserData("user-a");
		assert.throws(() => asUser(() => resolveSourcePath("~/uploads/u_1/notes.md")), /File-access configuration error/);
		setFileAccessPolicy(() => ({ restricted: false, folders: [] }));
		try {
			assert.throws(() => resolveSourcePath(path.join(process.env.HOME!, "home-secret.txt")), /no file scope/);
		} finally { setFileAccessPolicy(fileAccessPolicy); }
	});

	it("leaves desktop resolution home-relative when hosted mode is off", () => {
		setFileAccessPolicy(() => ({ restricted: false, folders: [] }));
		try {
			assert.equal(resolveSourcePath("home-secret.txt"), path.join(fs.realpathSync(process.env.HOME!), "home-secret.txt"));
		} finally { setFileAccessPolicy(fileAccessPolicy); }
	});
});
