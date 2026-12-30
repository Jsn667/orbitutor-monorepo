/**
 * Runs the slow work of the sync in a worker (ADR 0005, S4). Work that takes too
 * long, or that needs too much memory, stops only the worker. The lessons do not
 * change, because only the server gives a ready file its name.
 */
import { Worker } from "node:worker_threads";
import { PATHS } from "#server/config.ts";
import { registryState } from "../../agent/registry-scope.ts";
import { SERVICE_LIMITS } from "./limits.ts";
import type { Work } from "./work.ts";
import type { WorkRequest, WorkResponse } from "./worker.ts";

/** The worker gave no answer. `code` is a code of the sync service. */
export class WorkError extends Error {
	readonly code: "too-slow" | "try-later" | "failed" | "disk-full";
	constructor(code: WorkError["code"]) {
		super(`The sync work ended: ${code}`);
		this.name = "WorkError";
		this.code = code;
	}
}

interface Runner {
	worker: Worker | null;
	/** One item after the other, so two requests never prepare one lesson at the same time. */
	line: Promise<unknown>;
	/** The taken places. */
	waits: number;
	next: number;
	idle?: NodeJS.Timeout;
	/** The worker of `runAside`. */
	aside: Worker | null;
}
const runner = (): Runner => registryState("__lhSyncWork", (): Runner => ({ worker: null, aside: null, line: Promise.resolve(), waits: 0, next: 1 }));

function startWorker(): Worker {
	// The worker gets no key and no token of the learner: only the place of the data.
	const { NODE_ENV } = process.env;
	const worker = new Worker(new URL("./worker.ts", import.meta.url), {
		env: { LH_DATA_DIR: PATHS.data, ...(NODE_ENV ? { NODE_ENV } : {}) } as NodeJS.ProcessEnv,
		resourceLimits: { maxOldGenerationSizeMb: SERVICE_LIMITS.workerMemory },
	});
	worker.unref();
	worker.on("error", (error) => console.error("[sync] the worker stopped:", error));
	return worker;
}
function stopWorker(): void {
	const state = runner();
	clearTimeout(state.idle);
	void state.worker?.terminate().catch(() => undefined);
	state.worker = null;
}

export const isDiskFull = (code: unknown): boolean => code === "ENOSPC" || code === "EDQUOT";
/** One item for one worker. `onLate` stops the worker after the limit. */
async function ask<K extends keyof Work>(worker: Worker, name: K, input: Parameters<Work[K]>[0], limitMs: number, onLate: () => void): Promise<ReturnType<Work[K]>> {
	const id = runner().next++;
	let timer: NodeJS.Timeout | undefined;
	let onMessage: ((response: WorkResponse) => void) | undefined;
	let onEnd: (() => void) | undefined;
	try {
		return await new Promise((resolve, reject) => {
			timer = setTimeout(() => {
				onLate();
				reject(new WorkError("too-slow"));
			}, limitMs);
			onEnd = () => reject(new WorkError("failed"));
			onMessage = (response) => {
				if (response?.id !== id) return; // Node also uses this channel
				if ("error" in response) reject(new WorkError(isDiskFull(response.error) ? "disk-full" : "failed"));
				else resolve(response.output as ReturnType<Work[K]>);
			};
			worker.on("message", onMessage);
			worker.once("exit", onEnd);
			worker.postMessage({ id, name, input } satisfies WorkRequest);
		});
	} finally {
		clearTimeout(timer);
		if (onMessage) worker.off("message", onMessage);
		if (onEnd) worker.off("exit", onEnd);
	}
}
async function runNow<K extends keyof Work>(name: K, input: Parameters<Work[K]>[0], limitMs: number): Promise<ReturnType<Work[K]>> {
	const state = runner();
	clearTimeout(state.idle);
	if (!state.worker) {
		const started = (state.worker = startWorker());
		started.once("exit", () => {
			if (state.worker === started) state.worker = null;
		});
	}
	try {
		return await ask(state.worker, name, input, limitMs, stopWorker); // the next item gets a new worker
	} finally {
		clearTimeout(state.idle);
		state.idle = setTimeout(stopWorker, SERVICE_LIMITS.idleMs);
		state.idle.unref();
	}
}

/** A place in the line, for work that must not get "try-later". */
export interface Place {
	release(): void;
}
/** Too many taken places give "try-later". */
export function takePlace(): Place {
	const state = runner();
	if (state.waits >= SERVICE_LIMITS.queue) throw new WorkError("try-later");
	state.waits++;
	let isTaken = true;
	return {
		release: () => {
			if (isTaken) state.waits--;
			isTaken = false;
		},
	};
}

/** Runs one item after the items before it. Without a `place`, it takes one. */
export async function runWork<K extends keyof Work>(name: K, input: Parameters<Work[K]>[0], limitMs: number = SERVICE_LIMITS.workMs, place?: Place): Promise<ReturnType<Work[K]>> {
	const own = place ? null : takePlace();
	const state = runner();
	const result = state.line.then(() => runNow(name, input, limitMs));
	state.line = result.catch(() => undefined);
	try {
		return await result;
	} finally {
		own?.release();
	}
}
/** Runs one item in a worker of its own, so that no request waits for it. The caller starts only one at a time. */
export async function runAside<K extends keyof Work>(name: K, input: Parameters<Work[K]>[0], limitMs: number): Promise<ReturnType<Work[K]>> {
	const state = runner();
	const worker = (state.aside = startWorker());
	const stop = () => void worker.terminate().catch(() => undefined);
	try {
		return await ask(worker, name, input, limitMs, stop);
	} finally {
		stop();
		if (state.aside === worker) state.aside = null;
	}
}
/** Stops the work, and forgets what the worker keeps in memory. */
export function endWork(): void {
	stopWorker();
	void runner().aside?.terminate().catch(() => undefined);
}
