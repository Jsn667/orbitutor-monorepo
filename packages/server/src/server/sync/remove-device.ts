/**
 * "Remove device" (ADR 0005, S4). The order is important: first the disk knows
 * the removal, so that the next start continues it. Then the token goes, so that
 * the device cannot write between two parts. Then its data goes.
 *
 * The lessons, the ideas and the folders that the device sent stay. Its delete
 * records of unknown lessons, its practice lines and its practice marks go away.
 */
import { endRemoval, listRemovals, startRemoval, tokenIsGone } from "../../store/removed-devices.ts";
import { stores } from "../stores.ts";
import { dropMarksOf } from "./practice-marks.ts";

/**
 * Removes a device. `removeToken` belongs to the caller, because the gateway has
 * the tokens. It must also work when the token is gone already. False: a part of
 * the data is still here, and the app continues later. Throws when the list or
 * the token cannot change. Then the app refuses the device, and the caller tries again.
 */
export async function removeDevice(id: string, removeToken: () => void | Promise<void>): Promise<boolean> {
	startRemoval(id);
	await removeToken();
	tokenIsGone(id);
	return forget(id);
}

/** The devices that the caller must give to `removeDevice` again after a start: their token can still be there. */
export const devicesWithToken = (): string[] => listRemovals().filter((device) => device.hasToken).map((device) => device.id);

async function forget(id: string): Promise<boolean> {
	const { syncStore } = stores;
	try {
		dropMarksOf(id);
		if ((await syncStore.forgetDevice(id)) > 0) return false;
		syncStore.forgetPracticeLines(id);
		if (listRemovals().some((device) => device.id === id && !device.hasToken)) endRemoval(id);
		return true;
	} catch (error) {
		console.error("[sync] the data of a removed device is still here. The app tries again later:", error);
		return false;
	}
}

/** Continues the removals that a stop or an error left. It never throws. */
export async function continueRemovals(): Promise<void> {
	try {
		for (const { id } of listRemovals()) await forget(id);
	} catch (error) {
		console.error("[sync] the list of the removed devices cannot be read. The app tries again later:", error);
	}
}
