/**
 * The two adapters the chat/job/plugin-record contract cases run against:
 *
 *  - fs: the desktop singletons in src/store/ over the runner's LH_DATA_DIR
 *    (the runner sets it before importing this file);
 *  - pg: the hosted adapters built by the real loader and write queue
 *    (src/store/pg/user-data-loader.ts) on a throwaway Postgres, one fresh
 *    user per session, with an in-memory blob store and an open lease fence.
 *
 * `reopen()` makes everything durable and reads it back the way a fresh
 * process would: a no-op for fs (every read hits the disk), flush + a new
 * load for pg.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChatStore, JobStore } from "@orbitutor/core/ports";
import type { Stores } from "../../server/active-stores.ts";
import type { UserData } from "../../server/user-data.ts";
import type { BlobPort } from "../../server/pg/types.ts";
import type { CorePluginDataLocation } from "@orbitutor/server/store/plugin-data-paths.ts";
import type { TestDb } from "../helpers/hosted-pg.ts";

export const CONTRACT_CORE_PLUGIN_IDS = ["fixture-core", "other-core"] as const;

export interface ContractSession {
	readonly chatStore: ChatStore;
	readonly jobStore: JobStore;
	readonly pluginRecordStores: Stores["pluginRecordStores"];
	/** Root and core location for readPluginTaskRecord / recoverPluginTaskRecords. */
	pluginsRoot: string;
	core: CorePluginDataLocation;
	/** A core plugin's data directory (the parent of agents/ and tasks/). */
	pluginDataDirectory(pluginId: string): string;
	/** Persist everything, then read back from storage. */
	reopen(): Promise<void>;
}

export interface ContractAdapter {
	name: "fs" | "pg";
	open(): Promise<ContractSession>;
	close(): Promise<void>;
}

/** A blob store in memory (keys are relative to the user's prefix). */
export function memoryBlobs(objects = new Map<string, { bytes: Uint8Array; contentType: string }>()): BlobPort & { objects: typeof objects } {
	return {
		objects,
		async put(key, bytes, contentType) { objects.set(key, { bytes: new Uint8Array(bytes), contentType }); },
		async get(key) { return objects.get(key)?.bytes ?? null; },
		async delete(key) { objects.delete(key); },
		async list(prefix) { return [...objects.keys()].filter((key) => key.startsWith(prefix)).sort(); },
	};
}

function pluginFolders() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-contract-plugins-"));
	const core: CorePluginDataLocation = { directory: path.join(root, "core-plugin-data"), ids: CONTRACT_CORE_PLUGIN_IDS };
	return { root, pluginsRoot: path.join(root, "plugins"), core };
}

export async function fsContractAdapter(): Promise<ContractAdapter> {
	const { desktopStores } = await import("../../server/active-stores.ts");
	const roots: string[] = [];
	return {
		name: "fs",
		async open() {
			const { root, pluginsRoot, core } = pluginFolders();
			roots.push(root);
			return {
				chatStore: desktopStores.chatStore,
				jobStore: desktopStores.jobStore,
				pluginRecordStores: desktopStores.pluginRecordStores,
				pluginsRoot,
				core,
				pluginDataDirectory: (pluginId) => path.join(core.directory, pluginId),
				async reopen() {},
			};
		},
		async close() {
			for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
		},
	};
}

export async function pgContractAdapter(): Promise<ContractAdapter & { db: TestDb }> {
	const { startTestDb } = await import("../helpers/hosted-pg.ts");
	const { createPgUserDataLoader } = await import("../../server/pg/user-data-loader.ts");
	const { pgSyncModule } = await import("../../server/pg/sync.ts");
	const { pgChatModule } = await import("../../server/pg/chats.ts");
	const { pgJobModule } = await import("../../server/pg/jobs.ts");
	const { pgPluginRecordModule } = await import("../../server/pg/plugin-records.ts");
	const { unavailableModule } = await import("../../server/pg/unavailable.ts");
	const db = await startTestDb();
	const roots: string[] = [];
	let users = 0;
	const modules = [
		pgChatModule, pgJobModule, pgPluginRecordModule, pgSyncModule,
		unavailableModule(["graphStore", "sourceOrganizationStore", "settingsStore", "themeStore", "authStore", "promptOverrideStore", "practiceReviewStore",
			"customAuthStore", "fileAccessSettingsStore", "renderSettingsStore", "graphFormatStore"], "not under contract here"),
	] as never;
	return {
		name: "pg",
		db,
		async open() {
			const userId = `contract-user-${++users}`;
			await db.createUser(userId);
			const blobs = memoryBlobs();
			const { root, pluginsRoot, core } = pluginFolders();
			roots.push(root);
			const loader = createPgUserDataLoader({
				pool: db.appPool, fence: async () => {}, blobsFor: () => blobs, epochFor: () => 1,
				scratchDirFor: () => path.join(root, "scratch"), modules,
			});
			let data: UserData = await loader(userId);
			return {
				get chatStore() { return data.stores.chatStore; },
				get jobStore() { return data.stores.jobStore; },
				get pluginRecordStores() { return data.stores.pluginRecordStores; },
				pluginsRoot,
				core,
				pluginDataDirectory: (pluginId) => path.join(core.directory, pluginId),
				async reopen() {
					await data.dispose();
					data = await loader(userId);
				},
			};
		},
		async close() {
			await db.stop();
			for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
		},
	};
}
