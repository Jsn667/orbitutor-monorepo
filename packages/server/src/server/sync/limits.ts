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
	/** The map work starts after this time with no request. Then the worker of the requests stops. */
	quietMs: 2_000,
	/** The map work waits so long for a time with no request. After that, the new ideas get simple places. */
	asideWaitMs: 60_000,
	/** So often can a request stop the map work. After that, the new ideas get simple places. */
	placesTries: 3,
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
	 * The memory in MB for the sum of all workers that run at the same time. Over
	 * it, only the worker stops. In Electron, the server and its workers share one
	 * memory area of 4 GB. A larger sum would let the workers take the place of the
	 * server, and then all stop. One permitted lesson can need 1,805 MB, and the map
	 * work 383 MB for 20,000 ideas. So `run-work.ts` never runs two workers.
	 */
	workerMemory: 2_048,
});
