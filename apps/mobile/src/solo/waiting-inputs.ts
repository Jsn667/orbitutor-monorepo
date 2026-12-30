/**
 * The inputs of the learner that wait for their model or for a summary. No turn
 * runs yet, but "Stop" must end the wait, and a delete must know of it.
 */
export type WaitingInputs = ReturnType<typeof createWaitingInputs>;

export function createWaitingInputs() {
	const waiting = new Map<string, Set<() => void>>();
	return {
		has: (id: string): boolean => waiting.has(id),

		/** Ends each wait of a session. False when nothing waits. */
		stop(id: string): boolean {
			const stops = waiting.get(id);
			stops?.forEach((stop) => stop());
			return stops !== undefined;
		},

		/** Runs `work`, which can use `orStopped` for each step that can take a long time. */
		async during(
			id: string,
			work: (orStopped: <T>(step: Promise<T>) => Promise<T | null>) => Promise<void>,
		): Promise<void> {
			let stop = () => {};
			const stopped = new Promise<null>((done) => (stop = () => done(null)));
			const stops = waiting.get(id) ?? new Set();
			waiting.set(id, stops.add(stop));
			try {
				await work((step) => Promise.race([stopped, step]));
			} finally {
				stops.delete(stop);
				if (stops.size === 0) waiting.delete(id);
			}
		},
	};
}
