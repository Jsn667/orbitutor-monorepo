/**
 * TEST-ONLY in-memory user-data loader for hosted mode
 * (src/server/hosted/user-data.ts). Each user gets the stores the test's
 * factory builds, a temp scratch directory, and counters for flush/dispose.
 * Never used by the app: WS2/WS3 ship the real Postgres loader.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Stores } from "../../src/server/hosted/active-stores.ts";
import type { UserData, UserDataLoader } from "../../src/server/hosted/user-data.ts";

export interface InMemoryUserData extends UserData {
	flushes: number;
	disposed: boolean;
}

export function createInMemoryUserDataLoader(makeStores: (userId: string) => Stores): {
	loader: UserDataLoader;
	loads: string[];
	users: Map<string, InMemoryUserData>;
	cleanup(): void;
} {
	const loads: string[] = [];
	const users = new Map<string, InMemoryUserData>();
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-user-data-"));
	const loader: UserDataLoader = async (userId) => {
		loads.push(userId);
		const scratchDir = path.join(root, encodeURIComponent(userId));
		fs.mkdirSync(scratchDir, { recursive: true });
		const data: InMemoryUserData = {
			stores: makeStores(userId),
			scratchDir,
			flushes: 0,
			disposed: false,
			async flush() { data.flushes++; },
			async dispose() { data.disposed = true; },
		};
		users.set(userId, data);
		return data;
	};
	return { loader, loads, users, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** An in-memory AuthStore + SettingsStore over `desktop` for every other member,
 * whose methods throw so a test notices any call that reached the wrong store. */
export function inMemoryStores(desktop: Stores, label: string): Stores & { authVars: Record<string, string> } {
	const authVars: Record<string, string> = {};
	let settings: ReturnType<Stores["settingsStore"]["readSettings"]> = null;
	const refuse = (member: string) => new Proxy({}, {
		get: (_target, method) => () => { throw new Error(`${label}: ${member}.${String(method)} is not part of this test double`); },
	});
	const out = Object.fromEntries(Object.keys(desktop).map((member) => [member, refuse(member)])) as unknown as Stores;
	out.authStore = {
		authVars: () => ({ ...authVars }),
		setAuthVar: (name, value) => { authVars[name] = value; },
		deleteAuthVar: (name) => { delete authVars[name]; },
	};
	out.settingsStore = {
		readSettings: () => settings,
		writeSettings: (raw) => { settings = raw as typeof settings; return settings!; },
	};
	return Object.assign(out, { authVars });
}
