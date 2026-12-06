/**
 * The hosted user-data loader (WS2a): builds one user's `UserData` (the
 * `Stores` of src/server/hosted/active-stores.ts over in-memory snapshots)
 * from Postgres, for `configureUserDataLoader`.
 *
 *  1. Every adapter module's `load` runs in ONE read-only, repeatable-read
 *     transaction scoped by RLS (`set_config('app.user_id', …, true)`), so all
 *     stores start from the same consistent snapshot.
 *  2. Modules with a `hydrate` step (chats: image blobs) then fetch their
 *     blobs, outside the transaction.
 *  3. One ordered write queue (./write-queue.ts) is created at the user's
 *     lease epoch; every module's `create` builds its sync stores over its
 *     snapshot and that queue.
 *
 * When the queue dies (a failed write or a lost lease) the loaded data no
 * longer matches Postgres: the loader removes it from the registry so the
 * next request loads the committed state again, then calls `onQueueDead`.
 */
import type pg from "pg";
import type { Stores } from "../../server/hosted/active-stores.ts";
import { getLoadedUserData, unregisterUserData, type UserData, type UserDataLoader } from "../../server/hosted/user-data.ts";
import type { BlobPort, LeaseFence, PgAdapterModule } from "./types.ts";
import { createWriteQueue } from "./write-queue.ts";
import { unavailableModule } from "./unavailable.ts";
import { pgChatModule } from "./chats.ts";
import { pgJobModule } from "./jobs.ts";
import { pgPluginRecordModule } from "./plugin-records.ts";
import { pgGraphModule } from "./graph.ts";
import { pgGraphMetaModule } from "./graph-meta.ts";
import { pgSettingsModule } from "./settings.ts";
import { pgThemesModule } from "./themes.ts";
import { pgPromptOverridesModule } from "./prompt-overrides.ts";

/** An adapter module, optionally with an async step between the read
 * transaction and `create` (fetching blobs). */
export type LoaderModule = PgAdapterModule<Partial<Stores>, unknown> & {
	hydrate?(snapshot: unknown, blobs: BlobPort): Promise<unknown>;
};

/** Every module the hosted Stores are built from. Each member of Stores must
 * come from exactly one module. */
export const USER_DATA_MODULES: readonly LoaderModule[] = [
	pgChatModule as LoaderModule,
	pgJobModule as LoaderModule,
	pgPluginRecordModule as LoaderModule,
	pgGraphModule as LoaderModule,
	pgGraphMetaModule as LoaderModule,
	pgSettingsModule as LoaderModule,
	pgThemesModule as LoaderModule,
	pgPromptOverridesModule as LoaderModule,
	// The per-user key stores are WS4's (envelope-encrypted user_secrets).
	unavailableModule(["authStore", "customAuthStore"], "WS4 pg AuthStore") as LoaderModule,
];

export interface PgUserDataLoaderOptions {
	/** The app-role pool (subject to RLS). */
	pool: pg.Pool;
	/** The lease check every write transaction runs (WS3). */
	fence: LeaseFence;
	/** The user's blob store (WS6). */
	blobsFor(userId: string): BlobPort;
	/** The lease epoch this machine holds for the user (WS3). */
	epochFor(userId: string): number | Promise<number>;
	/** The user's scratch directory on this machine (WS6). */
	scratchDirFor(userId: string): string;
	/** Called after a dead queue's data was dropped from the registry. */
	onQueueDead?(userId: string, error: unknown): void;
	/** Override the module list (tests). */
	modules?: readonly LoaderModule[];
}

const STORE_MEMBERS = [
	"chatStore", "graphStore", "sourceOrganizationStore", "jobStore", "settingsStore", "themeStore", "authStore",
	"promptOverrideStore", "customAuthStore", "fileAccessSettingsStore", "renderSettingsStore", "graphFormatStore", "pluginRecordStores",
] as const satisfies readonly (keyof Stores)[];

/** Read every module's snapshot in one RLS-scoped, consistent transaction. */
export async function loadSnapshots(pool: pg.Pool, userId: string, modules: readonly LoaderModule[]): Promise<unknown[]> {
	const client = await pool.connect();
	let broken: Error | undefined;
	try {
		await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
		await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
		const snapshots: unknown[] = [];
		for (const adapter of modules) snapshots.push(await adapter.load(client, userId));
		await client.query("COMMIT");
		return snapshots;
	} catch (error) {
		await client.query("ROLLBACK").catch((rollbackError: unknown) => {
			broken = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
		});
		throw error;
	} finally {
		client.release(broken);
	}
}

export function createPgUserDataLoader(options: PgUserDataLoaderOptions): UserDataLoader {
	const modules = options.modules ?? USER_DATA_MODULES;
	return async (userId) => {
		const epoch = await options.epochFor(userId);
		const blobs = options.blobsFor(userId);
		const loaded = await loadSnapshots(options.pool, userId, modules);
		const snapshots = await Promise.all(modules.map((adapter, i) => (adapter.hydrate ? adapter.hydrate(loaded[i], blobs) : loaded[i])));

		let data: UserData | undefined;
		const queue = createWriteQueue({
			pool: options.pool, userId, epoch, fence: options.fence,
			onDead(error) {
				let registered: UserData | undefined;
				try { registered = getLoadedUserData(userId); } catch { registered = undefined; }
				if (data && registered === data) unregisterUserData(userId);
				options.onQueueDead?.(userId, error);
			},
		});
		const ctx = { userId, queue, blobs };
		const parts = modules.map((adapter, i) => adapter.create(snapshots[i], ctx));
		const stores = {} as Record<string, unknown>;
		for (const part of parts) {
			for (const [member, value] of Object.entries(part)) {
				if (member in stores) throw new Error(`Two hosted adapter modules provide ${member}`);
				stores[member] = value;
			}
		}
		const missing = STORE_MEMBERS.filter((member) => !(member in stores));
		if (missing.length > 0) throw new Error(`No hosted adapter module provides ${missing.join(", ")}`);

		data = {
			stores: stores as unknown as Stores,
			scratchDir: options.scratchDirFor(userId),
			flush: () => queue.flush(),
			dispose: () => queue.close(),
		};
		return data;
	};
}
