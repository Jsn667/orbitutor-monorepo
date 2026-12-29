/**
 * The web app has no Trash and no sync (ADR 0005): a delete is final, and this
 * module has no table. The shared server code asks `hasTrash()` first.
 */
import { noSyncStore, type Stores } from "../active-stores.ts";
import type { PgAdapterModule } from "./types.ts";

export const pgSyncModule: PgAdapterModule<Pick<Stores, "syncStore">, null> = {
	load: async () => null,
	create: () => ({ syncStore: noSyncStore }),
};
