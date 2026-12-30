/** The limits of the sync service (ADR 0005, section 9). `SYNC_LIMITS` has the ones of the records, and `STORE_LIMITS` the ones of the disk. */
const MB = 1024 * 1024;
export const SERVICE_LIMITS = Object.freeze({
	/** Each body and each answer. The proxy of the apps cuts a body at this size without an error, so this size is too large already. */
	bodyBytes: 26 * MB,
	/** The families on one page of the manifest. */
	page: 1_000,
	/** After this time, the page ends early. The next page goes on. */
	pageMs: 20_000,
	unavailable: 5_000,
	/** One work item of the worker. */
	workMs: 60_000,
	/** The graph of a phone. The first one can need the messages of all lessons. */
	graphMs: 180_000,
	/** The places of new ideas on the map. After this time, the map makes its own places. */
	placesMs: 20_000,
	/** The places in the line. A lesson from a phone takes two. */
	queue: 16,
	/** A worker with no work goes away, so it keeps no lesson in memory. */
	idleMs: 60_000,
	/** The requests for one lesson in ten minutes. */
	lessonRequests: 200,
	lessonRequestsMs: 10 * 60 * 1000,
	/** The free place that stays on the disk. */
	freeBytes: 1024 * MB,
	/**
	 * The memory of the worker in MB. Over it, only the worker stops. In Electron,
	 * the server and its workers share one memory area of 4 GB. A larger number
	 * would let the worker take the place of the server, and then both stop.
	 */
	workerMemory: 2_048,
});
