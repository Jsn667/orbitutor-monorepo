/**
 * Core plugin data in hosted mode (web app WS6): each user's plugin data dir
 * lives in their scratch dir and is mirrored to `u/<id>/plugins/<pluginId>/`.
 * Flashcards written on machine A survive a machine change: sync, dispose,
 * then restore into machine B's empty scratch dir.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-plugins-"));
process.env.LH_DATA_DIR = path.join(directory, "data");

await import("./helpers/hosted-hooks.ts"); // first: the server package hooks (src/server/hosted/hooks.ts)
const { blobsFor, createFsBlobStore } = await import("../src/server/hosted/blobs.ts");
const { disposeUserScratch, pluginDataRoot, restorePluginData, syncPluginData } = await import("../src/server/hosted/scratch.ts");
const { safePluginDataDirectory } = await import("@orbitutor/server/store/plugin-data-paths.ts");
const require = createRequire(import.meta.url);
const { openStore } = require("../../../packages/server/plugins/flashcards/src/store.cjs") as { openStore(directory: string): { get(): { decks: { id: string; name: string }[]; revision: number }; change(update: (state: { decks: { id: string; name: string }[] }) => void): void } };

after(() => fs.rmSync(directory, { recursive: true, force: true }));

const store = createFsBlobStore(path.join(directory, "r2"));
const machine = (name: string, userId: string) => path.join(directory, name, "scratch", userId);
/** The data dir a per-user runtime hands a core plugin (core.dataDirectory = pluginDataRoot(scratch)). */
const flashcardsDir = (scratchDir: string) => safePluginDataDirectory(path.join(scratchDir, "community"), "flashcards", { directory: pluginDataRoot(scratchDir), ids: ["flashcards"] }, true)!;

describe("plugin data storage", () => {
	it("flashcards survive a machine change (sync, dispose, restore)", async () => {
		const blobs = blobsFor("user-a", store);
		const scratchA = machine("machine-a", "user-a");
		await restorePluginData("user-a", { scratchDir: scratchA, blobs });
		const dirA = flashcardsDir(scratchA);
		assert.equal(dirA, path.join(scratchA, "plugins", "flashcards"));
		openStore(dirA).change((state) => { state.decks.push({ id: "deck-1", name: "Linear algebra" }); });
		fs.mkdirSync(path.join(dirA, "sources"), { recursive: true });
		fs.writeFileSync(path.join(dirA, "sources", "s.md"), "# Source");
		assert.deepEqual(await syncPluginData("user-a", { scratchDir: scratchA, blobs }), { uploaded: 2, deleted: 0 });
		assert.deepEqual((await blobs.list("plugins/")).sort(), ["plugins/flashcards/flashcards.json", "plugins/flashcards/sources/s.md"]);
		assert.deepEqual(await syncPluginData("user-a", { scratchDir: scratchA, blobs }), { uploaded: 0, deleted: 0 }, "unchanged files are not re-sent");

		// Machine A evicts the user (or dies after the last awaited sync).
		await disposeUserScratch("user-a", { scratchDir: scratchA, blobs });
		assert.equal(fs.existsSync(scratchA), false);

		// Machine B takes over with an empty scratch dir.
		const scratchB = machine("machine-b", "user-a");
		await restorePluginData("user-a", { scratchDir: scratchB, blobs });
		const restored = openStore(flashcardsDir(scratchB)).get();
		assert.deepEqual(restored.decks.map((d) => d.name), ["Linear algebra"]);
		assert.equal(fs.readFileSync(path.join(scratchB, "plugins", "flashcards", "sources", "s.md"), "utf8"), "# Source");

		// A deletion on B reaches storage.
		fs.rmSync(path.join(scratchB, "plugins", "flashcards", "sources", "s.md"));
		assert.deepEqual(await syncPluginData("user-a", { scratchDir: scratchB, blobs }), { uploaded: 0, deleted: 1 });
		assert.deepEqual(await blobs.list("plugins/"), ["plugins/flashcards/flashcards.json"]);
	});

	it("restore replaces stale local data, ignores unsafe keys, and keeps users apart", async () => {
		const blobsB = blobsFor("user-b", store);
		await blobsB.put("plugins/flashcards/flashcards.json", new TextEncoder().encode("{\"b\":1}"), "application/octet-stream");
		await blobsB.put("plugins/Not_A_Plugin/x", new Uint8Array([1]), "application/octet-stream");
		await blobsB.put("plugins/loose.bin", new Uint8Array([1]), "application/octet-stream");
		const scratch = machine("machine-c", "user-b");
		fs.mkdirSync(path.join(scratch, "plugins", "flashcards"), { recursive: true });
		fs.writeFileSync(path.join(scratch, "plugins", "flashcards", "stale.json"), "old");
		await restorePluginData("user-b", { scratchDir: scratch, blobs: blobsB });
		assert.deepEqual(fs.readdirSync(path.join(scratch, "plugins")), ["flashcards"]);
		assert.deepEqual(fs.readdirSync(path.join(scratch, "plugins", "flashcards")), ["flashcards.json"]);
		assert.equal(fs.readFileSync(path.join(scratch, "plugins", "flashcards", "flashcards.json"), "utf8"), "{\"b\":1}");
		assert.deepEqual(await blobsFor("user-a", store).list("plugins/"), ["plugins/flashcards/flashcards.json"], "user A's objects untouched");
	});

	it("plugins-state.json (enable/disable) is mirrored at u/<id>/plugins-state.json and restored on another machine", async () => {
		const blobs = blobsFor("user-d", store);
		const scratchA = machine("machine-e", "user-d");
		await restorePluginData("user-d", { scratchDir: scratchA, blobs });
		const state = JSON.stringify({ version: 1, enabled: { flashcards: true } });
		fs.writeFileSync(path.join(scratchA, "plugins-state.json"), state);
		assert.deepEqual(await syncPluginData("user-d", { scratchDir: scratchA, blobs }), { uploaded: 1, deleted: 0 });
		assert.equal(new TextDecoder().decode((await blobs.get("plugins-state.json"))!), state);
		await disposeUserScratch("user-d", { scratchDir: scratchA, blobs });

		const scratchB = machine("machine-f", "user-d");
		fs.mkdirSync(scratchB, { recursive: true });
		await restorePluginData("user-d", { scratchDir: scratchB, blobs });
		assert.equal(fs.readFileSync(path.join(scratchB, "plugins-state.json"), "utf8"), state);

		// Removed locally → removed from storage; a stale local file is replaced at restore.
		fs.rmSync(path.join(scratchB, "plugins-state.json"));
		assert.deepEqual(await syncPluginData("user-d", { scratchDir: scratchB, blobs }), { uploaded: 0, deleted: 1 });
		const scratchC = machine("machine-g", "user-d");
		fs.mkdirSync(scratchC, { recursive: true });
		fs.writeFileSync(path.join(scratchC, "plugins-state.json"), "stale");
		await restorePluginData("user-d", { scratchDir: scratchC, blobs });
		assert.equal(fs.existsSync(path.join(scratchC, "plugins-state.json")), false);

		// A symlinked state file is never followed or uploaded.
		fs.writeFileSync(path.join(directory, "outside-state.json"), "secret");
		fs.symlinkSync(path.join(directory, "outside-state.json"), path.join(scratchC, "plugins-state.json"));
		await syncPluginData("user-d", { scratchDir: scratchC, blobs });
		assert.equal(await blobs.get("plugins-state.json"), null);
	});

	it("never follows symlinks out of the plugin data dir", async () => {
		const blobs = blobsFor("user-c", store);
		const scratch = machine("machine-d", "user-c");
		await restorePluginData("user-c", { scratchDir: scratch, blobs });
		fs.mkdirSync(path.join(scratch, "plugins", "flashcards"), { recursive: true });
		fs.writeFileSync(path.join(directory, "outside.txt"), "secret");
		fs.symlinkSync(path.join(directory, "outside.txt"), path.join(scratch, "plugins", "flashcards", "link.txt"));
		await syncPluginData("user-c", { scratchDir: scratch, blobs });
		assert.deepEqual(await blobs.list("plugins/"), []);
	});
});
