/**
 * The devices that the learner removes (ADR 0005, S4), in
 * `<dataDir>/sync/removing/<device id>.json`. A device has its file before its
 * first data goes away, and until its token and its data are gone. Thus a stop
 * in the middle leaves no part behind. The id is the name of the file: when the
 * text is damaged, the app still refuses this device, and no other one. The id
 * of a device never comes back: a new pairing gets a new id.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { registryState } from "../agent/registry-scope.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import { SYNC_DIR } from "./sync-files.ts";

const DIR = path.join(/* turbopackIgnore: true */ SYNC_DIR, "removing");
const DEVICE = /^dev_[A-Za-z0-9_-]{8,64}$/;
export const isDeviceId = (id: string): boolean => DEVICE.test(id);
export interface Removal {
	id: string;
	/** The token of the device is not gone yet. */
	hasToken: boolean;
}

const fileOf = (id: string): string => path.join(/* turbopackIgnore: true */ DIR, `${id}.json`);
/** With a damaged text, or when the read gives an error, the token can still be there. The other removals continue. */
function hasToken(id: string): boolean {
	try {
		const text = fs.readFileSync(/* turbopackIgnore: true */ fileOf(id), "utf8");
		return (JSON.parse(text) as { hasToken?: unknown } | null)?.hasToken !== false;
	} catch (error) {
		console.error(`[sync] the record of the removal of ${id} cannot be read. The app removes the device again:`, error);
		return true;
	}
}
const save = (removal: Removal): void => writeFileAtomicSync(fileOf(removal.id), JSON.stringify({ hasToken: removal.hasToken }), { mode: 0o600 });

function removalIds(): string[] {
	try {
		return fs.readdirSync(/* turbopackIgnore: true */ DIR).flatMap((name) => (name.endsWith(".json") && isDeviceId(name.slice(0, -5)) ? [name.slice(0, -5)] : [])).sort();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}
export const listRemovals = (): Removal[] => removalIds().map((id) => ({ id, hasToken: hasToken(id) }));

/** The ids on the disk, and the ones that were removed since the start of the app: a request of such a device can still run. */
const refused = (): Set<string> => registryState("__lhRemovedDevices", () => new Set(removalIds()));
export const isRemovedDevice = (id: string): boolean => refused().has(id);

/** From now on, the app refuses the device. */
export function startRemoval(id: string): void {
	if (!isDeviceId(id)) throw new Error("This is not the id of a device");
	fs.mkdirSync(/* turbopackIgnore: true */ DIR, { recursive: true, mode: 0o700 });
	save({ id, hasToken: true });
	refused().add(id);
}
export const tokenIsGone = (id: string): void => save({ id, hasToken: false });
export function endRemoval(id: string): void {
	fs.rmSync(/* turbopackIgnore: true */ fileOf(id), { force: true });
	removeLeftoverTemps(fileOf(id));
}
