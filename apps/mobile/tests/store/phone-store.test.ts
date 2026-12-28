/**
 * The store as the phone opens it: `openPhoneStore` with the real files of a
 * version 1 store. Only the two native modules are replaced, with Node's.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { COPY } from "@/store/store-copy";

import { RAW, V1_LESSON, writeStoreV1 } from "../helpers/store-v1";

const mockDisk = { documents: "" };
jest.mock("expo", () => ({ requireOptionalNativeModule: () => ({}) }));
jest.mock("expo-sqlite", () => ({
	openDatabaseSync(name: string) {
		const { DatabaseSync } = jest.requireActual("node:sqlite");
		const { join } = jest.requireActual("node:path");
		const db = new DatabaseSync(join(mockDisk.documents, "SQLite", name));
		return {
			execSync: (source: string) => db.exec(source),
			runSync: (source: string, params: unknown[]) => db.prepare(source).run(...params),
			getAllSync: (source: string, params: unknown[]) => db.prepare(source).all(...params),
		};
	},
}));
jest.mock("expo-file-system", () => {
	const nodeFs = jest.requireActual("node:fs");
	const { join, dirname } = jest.requireActual("node:path");
	// The rules of the native module: no copy and no rename over a file.
	const free = (name: string) => {
		if (nodeFs.existsSync(name)) throw new Error("The file exists.");
		return name;
	};
	class File {
		uri: string;
		constructor(...parts: (string | File)[]) {
			this.uri = join(...parts.map((part) => (typeof part === "string" ? part : part.uri)));
		}
		get exists() {
			return nodeFs.existsSync(this.uri);
		}
		copySync(next: File) {
			nodeFs.copyFileSync(this.uri, free(next.uri));
		}
		rename(name: string) {
			nodeFs.renameSync(this.uri, free(join(dirname(this.uri), name)));
		}
		delete() {
			nodeFs.rmSync(this.uri);
		}
	}
	return {
		File,
		Directory: File,
		Paths: {
			get document() {
				return mockDisk.documents;
			},
		},
	};
});

let folder: string;
beforeEach(() => {
	mockDisk.documents = fs.mkdtempSync(path.join(os.tmpdir(), "lh-phone-"));
	folder = path.join(mockDisk.documents, "SQLite");
	fs.mkdirSync(folder);
	writeStoreV1(path.join(folder, "local-store.db"));
	jest.useFakeTimers();
});
afterEach(() => {
	jest.useRealTimers();
	fs.rmSync(mockDisk.documents, { recursive: true, force: true });
});

/** One start of the app. */
function start() {
	let store: ReturnType<typeof import("@/store/local-store").openPhoneStore> = null;
	jest.isolateModules(() => {
		// eslint-disable-next-line @typescript-eslint/no-require-imports
		const { openPhoneStore } =
			require("@/store/local-store") as typeof import("@/store/local-store");
		const log = jest.fn();
		store = openPhoneStore(log);
		expect(openPhoneStore(log)).toBe(store);
		expect(log).not.toHaveBeenCalled();
	});
	return store!;
}
const names = () =>
	fs
		.readdirSync(folder)
		.filter((name) => !/-(wal|shm)$/.test(name))
		.sort();
const hasRaw = () =>
	fs.readdirSync(folder).some((name) => fs.readFileSync(path.join(folder, name)).includes(RAW));

it("opens the old store at once, then cleans up, and removes the copy at the next start", () => {
	const first = start();
	expect(first.chats.getChat(V1_LESSON)!.messages).toHaveLength(4);
	const tries = "SELECT value FROM meta WHERE key = 'old_pages_tries'";
	expect(first.db.first(tries)).toEqual({ value: "3" });
	jest.runAllTimers();
	expect(first.db.first(tries)).toBeNull();
	expect(names()).toEqual(["local-store.db", `local-store.db${COPY}`]);
	expect(hasRaw()).toBe(true);

	const second = start();
	jest.runAllTimers();
	expect(names()).toEqual(["local-store.db"]);
	expect(hasRaw()).toBe(false);
	expect(second.chats.getChat(V1_LESSON)!.messages).toHaveLength(4);
});
