/**
 * The devices that the learner removes (ADR 0005, S4), in
 * `<dataDir>/sync/removing.json`. A device is in the list before its first data
 * goes away, and until its token and its data are gone. Thus a stop in the
 * middle leaves no part behind. The id of a device never comes back: a new
 * pairing gets a new id.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { registryState } from "../agent/registry-scope.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { SYNC_DIR } from "./sync-files.ts";

const FILE = path.join(/* turbopackIgnore: true */ SYNC_DIR, "removing.json");
export interface Removal {
	id: string;
	/** The token of the device is not gone yet. */
	hasToken: boolean;
}

function readFile(): Removal[] {
	let text: string;
	try {
		text = fs.readFileSync(/* turbopackIgnore: true */ FILE, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	try {
		const list = (JSON.parse(text) as { devices: Removal[] }).devices;
		return list.filter(({ id }) => typeof id === "string").map(({ id, hasToken }) => ({ id, hasToken: hasToken !== false }));
	} catch {
		console.error("[sync] the list of the removed devices is damaged. The app starts a new one.");
		fs.renameSync(FILE, `${FILE}.damaged`);
		return [];
	}
}
function writeFile(devices: readonly Removal[]): void {
	if (devices.length === 0) return fs.rmSync(/* turbopackIgnore: true */ FILE, { force: true });
	fs.mkdirSync(/* turbopackIgnore: true */ SYNC_DIR, { recursive: true, mode: 0o700 });
	writeFileAtomicSync(FILE, JSON.stringify({ devices }), { mode: 0o600 });
}

/** The ids of the file, and of the devices that were removed since the start of the app: a request of such a device can still run. */
const refused = (): Set<string> => registryState("__lhRemovedDevices", () => new Set(readFile().map((device) => device.id)));
export const isRemovedDevice = (id: string): boolean => refused().has(id);

export const listRemovals = (): Removal[] => readFile();
/** From now on, the app refuses the device. */
export function startRemoval(id: string): void {
	const devices = readFile();
	if (!devices.some((device) => device.id === id)) writeFile([...devices, { id, hasToken: true }]);
	refused().add(id);
}
export const tokenIsGone = (id: string): void => writeFile(readFile().map((device) => (device.id === id ? { id, hasToken: false } : device)));
export const endRemoval = (id: string): void => writeFile(readFile().filter((device) => device.id !== id));
