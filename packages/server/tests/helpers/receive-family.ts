/** A lesson from a phone, on the way of the app (`prepareReceived` and `commitLesson`), but with no worker. Set `LH_DATA_DIR` before the import. */
import fs from "node:fs";
import type { Arrival, WireFamily } from "@orbitutor/core/sync/index";

const { prepareReceived } = await import("../../src/store/sync-prepare.ts");
const { readyFolder, removeReady } = await import("../../src/store/sync-commit.ts");
const { commitLesson } = await import("../../src/store/sync-receive.ts");

/** One request for each version. Throws an error with the state as its code when the computer refuses the lesson. */
export function receiveFamily(id: string, { versions, deletes }: WireFamily, arrival: Arrival, limit?: number): { tooLarge: number; full: number } {
	let [tooLarge, full] = [0, 0];
	for (const one of versions.length > 0 ? versions.map((version) => [version]) : [[]]) {
		const folder = readyFolder();
		fs.mkdirSync(folder, { recursive: true });
		try {
			const prepared = prepareReceived(id, { versions: one, deletes }, arrival, { unavailable: new Set(), folder, limit });
			if (prepared.state !== "ready") throw Object.assign(new Error("the computer refused the lesson"), { code: prepared.state });
			if (!commitLesson(prepared.write, prepared.growth, arrival.now)) throw new Error("the lesson changed");
			if (prepared.answer.place === "too-large") tooLarge++;
			full += prepared.answer.full;
		} finally {
			removeReady(folder);
		}
	}
	return { tooLarge, full };
}
