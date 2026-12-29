/**
 * The local store (issue 09): one SQLite database with the four port
 * adapters and the outbox. `createLocalStore` takes an open database (tests
 * use node:sqlite); `openPhoneStore` opens the phone's database and gives
 * null when it cannot (no native module in an old dev build, a failed
 * migration, a newer schema). The app then works from the Mac as before.
 */
import type { GraphStore, SettingsStore } from "@/lib/shared";

import { createChatRows } from "./chat-rows";
import { createChatStore, defaultRandomHex, type LocalChatStore } from "./chat-store";
import { createComputerRows } from "./computer-rows";
import { createFamilyStore } from "./family-store";
import { createGraphRows } from "./graph-rows";
import { createGraphStore } from "./graph-store";
import { createGraphSync, type GraphTrashLimit } from "./graph-sync";
import type { ImageFiles } from "./image-files";
import { createJobStore, type LocalJobStore } from "./job-store";
import { createOrganizationStore } from "./organization-store";
import { createOutbox, NO_OUTBOX, type Outbox } from "./outbox";
import { createPictures } from "./pictures";
import { createPracticeStore } from "./practice-store";
import { migrate, SCHEMA_VERSION } from "./schema";
import { eraseOldPages } from "./schema-v2";
import { createSettingsStore } from "./settings-store";
import type { SqlDatabase } from "./sql";
import { removeCopy, type StoreFiles } from "./store-copy";
import { createSyncStore, type SyncStore } from "./sync-store";

export interface LocalStore {
	db: SqlDatabase;
	chats: LocalChatStore;
	graph: GraphStore;
	jobs: LocalJobStore;
	settings: SettingsStore;
	outbox: Outbox;
	/** The families, the Trash and the state of the two-way sync (ADR 0005). */
	sync: SyncStore;
	/** The graph store again, but its writes add no outbox rows (the golden import). */
	imports: { graph: GraphStore };
	/** The slow work after a change of the schema. Call it one time, after the first screen. */
	tidy(): void;
}

export interface LocalStoreDeps {
	db: SqlDatabase;
	files: ImageFiles;
	/** The file of the store. Without it, there is no copy before a change of the schema. */
	storeFiles?: StoreFiles;
	now?: () => string;
	randomHex?: () => string;
	/** Only a test gives other limits. */
	familyBytes?: number;
	graphTrash?: GraphTrashLimit;
}

/** Migrates the database, then makes the stores. Throws when the migration fails. */
export function createLocalStore(deps: LocalStoreDeps): LocalStore {
	const { db, files, storeFiles, graphTrash } = deps;
	const now = deps.now ?? (() => new Date().toISOString());
	const randomHex = deps.randomHex ?? defaultRandomHex;
	const versionBefore = migrate(db, storeFiles);
	const outbox = createOutbox(db, now);
	const pictures = createPictures(db, files);
	const rows = createChatRows(db, files, pictures);
	const graphRows = createGraphRows(db);
	const computers = createComputerRows(db);
	const families = createFamilyStore({ ...deps, rows, pictures, outbox, now, randomHex });
	return {
		db,
		chats: createChatStore({
			db,
			rows,
			outbox,
			now,
			randomHex,
			moveToTrash: families.moveToTrash,
		}),
		graph: createGraphStore(db, graphRows, outbox),
		jobs: createJobStore({ db, outbox, now, randomHex }),
		settings: createSettingsStore(db, outbox),
		outbox,
		sync: createSyncStore(db, computers, {
			families,
			graph: createGraphSync(db, graphRows, families, computers, graphTrash && (() => graphTrash)),
			organization: createOrganizationStore(db),
			practice: createPracticeStore(db),
			pictures,
		}),
		imports: {
			graph: createGraphStore(db, graphRows, NO_OUTBOX),
		},
		tidy() {
			// This start opened the new version with no change, so nobody needs the copy.
			// First the copy: then the file has space for its new pages.
			if (storeFiles && versionBefore === SCHEMA_VERSION) removeCopy(storeFiles);
			eraseOldPages(db);
		},
	};
}

/** The first screen draws and shows its lessons before the slow work. */
const TIDY_AFTER_MS = 2000;

export const PHONE_DATABASE = "local-store.db";

let phoneStore: LocalStore | null = null;
let phoneDatabase: SqlDatabase | null = null;

/**
 * Opens the phone's store once, or gives null when it cannot. `log` gets the reason
 * (never the screen).
 */
export function openPhoneStore(log: (reason: unknown) => void): LocalStore | null {
	try {
		// eslint-disable-next-line @typescript-eslint/no-require-imports
		const { openPhoneDatabase } = require("./expo-sql") as typeof import("./expo-sql");
		const { phoneImageFiles, phoneStoreFiles } =
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			require("./phone-image-files") as typeof import("./phone-image-files");
		// A failed migration runs again at the next call, with the same connection.
		phoneDatabase ??= openPhoneDatabase(PHONE_DATABASE);
		if (!phoneStore) {
			phoneStore = createLocalStore({
				db: phoneDatabase,
				files: phoneImageFiles(),
				storeFiles: phoneStoreFiles(PHONE_DATABASE),
			});
			const { tidy } = phoneStore;
			setTimeout(() => {
				try {
					tidy();
				} catch (error) {
					log(error); // the lessons work without it, and the next start does it again
				}
			}, TIDY_AFTER_MS);
		}
		return phoneStore;
	} catch (error) {
		log(error);
		return null;
	}
}
