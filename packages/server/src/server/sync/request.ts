/** What each sync route does before its own work: the store, the phone, the size of the body and the errors. */
import { isRemovedDevice } from "../../store/removed-devices.ts";
import { SyncStoreError } from "../../store/sync-load.ts";
import { stores } from "../stores.ts";
import { bad, SyncServiceError } from "./answers.ts";
import { isDiskFull, WorkError } from "./run-work.ts";

/**
 * The id of the phone. Only the gateway of the desktop writes this header. It
 * takes the id from the token of the phone, and it removes a header with this
 * name that the phone sent (slice S5).
 */
export const DEVICE_HEADER = "x-orbitutor-sync-device";
const DEVICE = /^dev_[A-Za-z0-9_-]{8,64}$/;

function asServiceError(error: unknown): SyncServiceError {
	if (error instanceof SyncServiceError) return error;
	if (error instanceof WorkError) return new SyncServiceError(error.code);
	if (error instanceof SyncStoreError) return new SyncServiceError(error.code === "id" ? "same-name" : error.code === "busy" ? "lesson-busy" : error.code);
	console.error("[sync] a request failed:", error);
	return new SyncServiceError(isDiskFull((error as NodeJS.ErrnoException | null)?.code) ? "disk-full" : "failed");
}

/** Call it again directly before a save: the learner can remove the phone while its request runs. */
export function checkPaired(device: string): void {
	if (isRemovedDevice(device)) throw new SyncServiceError("not-paired");
}

/** `work` gets the id of the phone. An app with no Trash has no sync and answers 404. */
export async function syncRequest(request: Request, work: (device: string) => Promise<Response>): Promise<Response> {
	try {
		if (!stores.syncStore.hasTrash()) throw new SyncServiceError("not-found");
		const device = request.headers.get(DEVICE_HEADER);
		if (device === null || !DEVICE.test(device)) throw new SyncServiceError("no-device");
		checkPaired(device);
		return await work(device);
	} catch (error) {
		return bad(asServiceError(error));
	}
}

/** The bytes of a body. A body with `limit` bytes or more gives "too-large", also when its length is false or missing. */
export async function bodyOf(request: Request, limit: number): Promise<Uint8Array> {
	const tooLarge = () => new SyncServiceError("too-large");
	if (Number(request.headers.get("content-length") ?? 0) >= limit) throw tooLarge();
	const parts: Uint8Array[] = [];
	let size = 0;
	const reader = request.body?.getReader();
	while (reader) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.length;
		if (size >= limit) {
			void reader.cancel().catch(() => undefined);
			throw tooLarge();
		}
		parts.push(value);
	}
	return new Uint8Array(Buffer.concat(parts, size));
}
