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
import { createFamilyStore } from "./family-store";
import { createGraphRows } from "./graph-rows";
import { createGraphStore } from "./graph-store";
import { createGraphSync } from "./graph-sync";
import type { ImageFiles } from "./image-files";
import { createJobStore, type LocalJobStore } from "./job-store";
import { createOrganizationStore } from "./organization-store";
import { createOutbox, NO_OUTBOX, type Outbox } from "./outbox";
import { createPictures } from "./pictures";
import { createPracticeStore } from "./practice-store";
import { migrate } from "./schema";
import { createSettingsStore } from "./settings-store";
import type { SqlDatabase } from "./sql";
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
}

export interface LocalStoreDeps {
	db: SqlDatabase;
	files: ImageFiles;
	now?: () => string;
	randomHex?: () => string;
	/** Only a test gives another limit. */
	familyBytes?: number;
}

/** Migrates the database, then makes the stores. Throws when the migration fails. */
export function createLocalStore(deps: LocalStoreDeps): LocalStore {
	const { db, files } = deps;
	const now = deps.now ?? (() => new Date().toISOString());
	const randomHex = deps.randomHex ?? defaultRandomHex;
	migrate(db);
	const outbox = createOutbox(db, now);
	const pictures = createPictures(db, files);
	const rows = createChatRows(db, files, pictures);
	const graphRows = createGraphRows(db);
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
		sync: createSyncStore(db, {
			families,
			graph: createGraphSync(db, graphRows, families),
			organization: createOrganizationStore(db),
			practice: createPracticeStore(db),
			pictures,
		}),
		imports: {
			graph: createGraphStore(db, graphRows, NO_OUTBOX),
		},
	};
}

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
		const { phoneImageFiles } =
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			require("./phone-image-files") as typeof import("./phone-image-files");
		// A failed migration runs again at the next call, with the same connection.
		phoneDatabase ??= openPhoneDatabase(PHONE_DATABASE);
		phoneStore ??= createLocalStore({
			db: phoneDatabase,
			files: phoneImageFiles(),
		});
		return phoneStore;
	} catch (error) {
		log(error);
		return null;
	}
}
