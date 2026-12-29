/** The worker of the sync service. `run-work.ts` starts it and stops it. It answers one work item at a time. */
import { parentPort } from "node:worker_threads";
import { WORK } from "./work.ts";

export interface WorkRequest {
	id: number;
	name: keyof typeof WORK;
	input: unknown;
}
export type WorkResponse = { id: number; output: unknown } | { id: number; error: string };

parentPort!.on("message", ({ id, name, input }: WorkRequest) => {
	let response: WorkResponse;
	try {
		response = { id, output: (WORK[name] as (input: unknown) => unknown)(input) };
	} catch (error) {
		console.error(`[sync] the work "${name}" failed:`, error);
		response = { id, error: (error as NodeJS.ErrnoException).code ?? "error" };
	}
	parentPort!.postMessage(response);
});
