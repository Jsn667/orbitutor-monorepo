/**
 * Per-user scratch directories of hosted mode (WS6). Machine disks hold no
 * durable data: a user's scratch dir is a cache materialized from R2.
 *
 *   <ORBITUTOR_SCRATCH_DIR>/<userId>/uploads/<uploadId>/<name>   ← u/<id>/uploads/<uploadId>/<name>
 *   <ORBITUTOR_SCRATCH_DIR>/<userId>/plugins/<pluginId>/<path>   ↔ u/<id>/plugins/<pluginId>/<path>
 *   <ORBITUTOR_SCRATCH_DIR>/<userId>/plugins-state.json          ↔ u/<id>/plugins-state.json
 *
 * Uploads are copied down on demand (finalize on the owner machine, or
 * `materializeReferencedUploads` before a turn reads them). Core plugin data
 * and the plugin enable/disable state (`plugins-state.json`, written by the
 * plugin host beside the community directory) are restored when the user
 * loads (`restorePluginData`) and mirrored back after every plugin backend
 * call, enable/disable and refresh, and on eviction (`syncPluginData`).
 *
 * The learner file tools see `~/…` as the scratch dir (src/server/file-access.ts),
 * so an upload is referenced as `~/uploads/<uploadId>/<name>`.
 */
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { parseFilePaths } from "@orbitutor/core";
import { PLUGIN_ID_PATTERN } from "@orbitutor/core/plugins";
import { assertRelativeKey, assertUserId, blobsFor } from "./blobs.ts";
import { requireEnv } from "./env.ts";
import { getLoadedUserData } from "./user-data.ts";
import type { BlobPort } from "../../store/pg/types.ts";

export const UPLOADS_DIR = "uploads";
export const PLUGINS_DIR = "plugins";
/** The plugin host's enable/disable state, at the scratch root (plugins.ts). */
export const PLUGIN_STATE_FILE = "plugins-state.json";

/** Upload ids: `u_` + 32 lowercase hex characters. */
export const UPLOAD_ID = /^u_[0-9a-f]{32}$/;

/** `ORBITUTOR_SCRATCH_DIR`, resolved. Throws when unset. */
export function scratchRoot(): string {
	return path.resolve(/* turbopackIgnore: true */ requireEnv("ORBITUTOR_SCRATCH_DIR"));
}

/** The user's scratch dir on this machine. The user-data loader passes this
 * as `UserData.scratchDir`. */
export function userScratchDir(userId: string, root: string = scratchRoot()): string {
	return path.join(/* turbopackIgnore: true */ root, assertUserId(userId));
}

/** The loaded user's scratch dir, else the configured location. */
function scratchDirOf(userId: string, scratchDir?: string): string {
	if (scratchDir) return scratchDir;
	try { return getLoadedUserData(userId).scratchDir; }
	catch { return userScratchDir(userId); }
}

/** How a message references an upload (a rooted path the composer chips). */
export function uploadReferencePath(uploadId: string, name: string): string {
	return `~/${UPLOADS_DIR}/${uploadId}/${name}`;
}

/** The user-relative blob key of an upload. */
export function uploadBlobKey(uploadId: string, name: string): string {
	if (!UPLOAD_ID.test(uploadId)) throw new Error("Invalid upload id");
	return assertRelativeKey(`${UPLOADS_DIR}/${uploadId}/${name}`);
}

async function writeAtomic(file: string, bytes: Uint8Array): Promise<void> {
	await fs.mkdir(path.dirname(file), { recursive: true });
	const temp = `${file}.${randomBytes(6).toString("hex")}.part`;
	await fs.writeFile(temp, bytes);
	await fs.rename(temp, file);
}

async function isRegularFile(file: string): Promise<boolean> {
	try { return (await fs.lstat(file)).isFile(); }
	catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

async function exists(file: string): Promise<boolean> {
	try { await fs.lstat(file); return true; }
	catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

/** Write an upload's bytes into the scratch dir (finalize on this machine). */
export async function writeUploadToScratch(scratchDir: string, uploadId: string, name: string, bytes: Uint8Array): Promise<string> {
	const file = path.join(/* turbopackIgnore: true */ scratchDir, ...uploadBlobKey(uploadId, name).split("/"));
	await writeAtomic(file, bytes);
	return file;
}

/** Copy one upload down from R2 unless it is already in scratch. Returns the
 * local path, or null when the object does not exist. */
export async function materializeUpload(userId: string, upload: { uploadId: string; name: string }, options: { scratchDir?: string; blobs?: BlobPort } = {}): Promise<string | null> {
	const key = uploadBlobKey(upload.uploadId, upload.name);
	const file = path.join(/* turbopackIgnore: true */ scratchDirOf(userId, options.scratchDir), ...key.split("/"));
	if (await exists(file)) return file;
	const bytes = await (options.blobs ?? blobsFor(userId)).get(key);
	if (!bytes) return null;
	await writeAtomic(file, bytes);
	return file;
}

const UPLOAD_REFERENCE = /^~\/uploads\/(u_[0-9a-f]{32})\/([^/\\]+)$/;

/** Copy down every upload a message references (`~/uploads/<id>/<name>`).
 * Call before a turn so the file tools find them after a machine change. */
export async function materializeReferencedUploads(userId: string, text: string, options: { scratchDir?: string; blobs?: BlobPort } = {}): Promise<string[]> {
	const out: string[] = [];
	for (const part of parseFilePaths(text)) {
		if (part.kind !== "path") continue;
		const match = UPLOAD_REFERENCE.exec(part.path);
		if (!match) continue;
		const file = await materializeUpload(userId, { uploadId: match[1]!, name: match[2]! }, options);
		if (file) out.push(file);
	}
	return out;
}

// ── Core plugin data ────────────────────────────────────────────────────────

/** The `core.dataDirectory` a per-user plugin runtime uses: each core plugin's
 * data then lives at `<scratch>/plugins/<pluginId>/`. */
export function pluginDataRoot(scratchDir: string): string {
	return path.join(/* turbopackIgnore: true */ scratchDir, PLUGINS_DIR);
}

interface PluginSyncState {
	/** Per user: blob key → sha256 of what R2 holds, as of the last sync/restore. */
	synced: Map<string, Map<string, string>>;
	/** Per user: the tail of the serialized restore/sync chain. */
	chains: Map<string, Promise<unknown>>;
}
const syncGlobal = globalThis as typeof globalThis & { __lhHostedPluginSync?: PluginSyncState };
const syncState: PluginSyncState = syncGlobal.__lhHostedPluginSync ??= { synced: new Map(), chains: new Map() };

/** Run restore/sync for one user one at a time, in call order. */
function serialize<T>(userId: string, fn: () => Promise<T>): Promise<T> {
	const previous = syncState.chains.get(userId) ?? Promise.resolve();
	const next = previous.catch(() => {}).then(fn);
	const tail = next.catch(() => {});
	syncState.chains.set(userId, tail);
	void tail.then(() => { if (syncState.chains.get(userId) === tail) syncState.chains.delete(userId); });
	return next;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Regular files under `directory`, as `/`-joined relative paths. Symlinks
 * and other special files are skipped, never followed. */
async function regularFiles(directory: string, prefix = ""): Promise<string[]> {
	let entries: import("node:fs").Dirent[];
	try { entries = await fs.readdir(directory, { withFileTypes: true }); }
	catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
	const out: string[] = [];
	for (const entry of entries) {
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) out.push(...await regularFiles(path.join(directory, entry.name), rel));
		else if (entry.isFile()) out.push(rel);
	}
	return out;
}

function validPluginKey(key: string): boolean {
	if (key === PLUGIN_STATE_FILE) return true;
	try { assertRelativeKey(key); } catch { return false; }
	const [root, pluginId, ...rest] = key.split("/");
	return root === PLUGINS_DIR && typeof pluginId === "string" && PLUGIN_ID_PATTERN.test(pluginId) && rest.length > 0;
}

/** Replace the local plugin data with what R2 holds. Call while loading the
 * user, before the user's plugin runtime activates. */
export function restorePluginData(userId: string, options: { scratchDir?: string; blobs?: BlobPort } = {}): Promise<void> {
	return serialize(userId, async () => {
		const scratchDir = scratchDirOf(userId, options.scratchDir);
		const blobs = options.blobs ?? blobsFor(userId);
		const root = pluginDataRoot(scratchDir);
		await fs.rm(root, { recursive: true, force: true });
		await fs.rm(path.join(/* turbopackIgnore: true */ scratchDir, PLUGIN_STATE_FILE), { force: true });
		await fs.mkdir(root, { recursive: true });
		const synced = new Map<string, string>();
		for (const key of [...await blobs.list(`${PLUGINS_DIR}/`), PLUGIN_STATE_FILE]) {
			if (!validPluginKey(key)) continue;
			const bytes = await blobs.get(key);
			if (!bytes) continue;
			await writeAtomic(path.join(/* turbopackIgnore: true */ scratchDir, ...key.split("/")), bytes);
			synced.set(key, sha256(bytes));
		}
		syncState.synced.set(userId, synced);
	});
}

/** Mirror the local plugin data to R2: upload new or changed files, delete
 * objects whose file is gone. Await it after each plugin backend call (like
 * flush) and before evicting the user. */
export function syncPluginData(userId: string, options: { scratchDir?: string; blobs?: BlobPort } = {}): Promise<{ uploaded: number; deleted: number }> {
	return serialize(userId, async () => {
		const scratchDir = scratchDirOf(userId, options.scratchDir);
		const blobs = options.blobs ?? blobsFor(userId);
		let known = syncState.synced.get(userId);
		if (!known) {
			// No restore on this machine yet: compare against R2's listing, so
			// stale remote objects are still deleted.
			known = new Map((await blobs.list(`${PLUGINS_DIR}/`)).filter(validPluginKey).map((key) => [key, ""]));
			if (await blobs.get(PLUGIN_STATE_FILE)) known.set(PLUGIN_STATE_FILE, "");
		}
		const next = new Map<string, string>();
		let uploaded = 0;
		let deleted = 0;
		for (const key of [...(await regularFiles(pluginDataRoot(scratchDir))).map((rel) => `${PLUGINS_DIR}/${rel}`), PLUGIN_STATE_FILE]) {
			if (!validPluginKey(key)) continue;
			const file = path.join(/* turbopackIgnore: true */ scratchDir, ...key.split("/"));
			// regularFiles skips symlinks under plugins/; the state file is checked here.
			if (key === PLUGIN_STATE_FILE && !(await isRegularFile(file))) continue;
			let bytes: Uint8Array;
			try { bytes = new Uint8Array(await fs.readFile(file)); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
			const hash = sha256(bytes);
			if (known.get(key) !== hash) { await blobs.put(key, bytes, "application/octet-stream"); uploaded++; }
			next.set(key, hash);
		}
		for (const key of known.keys()) {
			if (!next.has(key)) { await blobs.delete(key); deleted++; }
		}
		syncState.synced.set(userId, next);
		return { uploaded, deleted };
	});
}

/** On eviction: mirror plugin data, then remove the user's scratch dir from
 * this machine. `sync: false` skips the mirror (the lease is lost: another
 * machine owns the user's R2 data now, or the caller already synced). */
export async function disposeUserScratch(userId: string, options: { scratchDir?: string; blobs?: BlobPort; sync?: boolean } = {}): Promise<void> {
	const scratchDir = scratchDirOf(userId, options.scratchDir);
	if (options.sync !== false) await syncPluginData(userId, { scratchDir, ...(options.blobs ? { blobs: options.blobs } : {}) });
	await serialize(userId, async () => {
		await fs.rm(scratchDir, { recursive: true, force: true });
		syncState.synced.delete(userId);
	});
}
