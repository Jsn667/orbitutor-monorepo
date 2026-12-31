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
	/** The items in the line, and the time of the last end. */
	busy: number;
	/** The number of `endWork` calls. */
	ends: number;
	lastEnd: number;
	/** The running call of `runAside`. There is one at a time. */
	aside: Aside | null;
	/** The workers that run. A stopped worker stays here until its memory is free. */
	live: Set<Worker>;
	/** Ends when the last stopped worker is gone. */
	stopped: Promise<unknown>;
}
interface Aside {
	/** `null` while the call waits for its start. */
	worker: Worker | null;
	end: "interrupted" | "stopped" | null;
}
const runner = (): Runner => registryState("__lhSyncWork", (): Runner => ({ worker: null, aside: null, live: new Set(), stopped: Promise.resolve(), line: Promise.resolve(), waits: 0, busy: 0, ends: 0, lastEnd: 0, next: 1 }));

/** All workers together have the memory of `workerMemory`, so the last one must be gone. */
function startWorker(): Worker {
	const { live } = runner();
	if (live.size > 0) throw new Error("Only one worker of the sync can run at a time");
	// The worker gets no key and no token of the learner: only the place of the data.
	const { NODE_ENV } = process.env;
	const worker = new Worker(new URL("./worker.ts", import.meta.url), {
		name: "sync",
		env: { LH_DATA_DIR: PATHS.data, ...(NODE_ENV ? { NODE_ENV } : {}) } as NodeJS.ProcessEnv,
		resourceLimits: { maxOldGenerationSizeMb: SERVICE_LIMITS.workerMemory },
	});
	live.add(worker);
	worker.once("exit", () => live.delete(worker));
	worker.unref();
	worker.on("error", (error) => console.error("[sync] the worker stopped:", error));
	return worker;
}
function terminate(worker: Worker | null): void {
	const state = runner();
	if (worker) state.stopped = Promise.all([state.stopped, worker.terminate().catch(() => undefined)]);
}
function stopWorker(): void {
	const state = runner();
	clearTimeout(state.idle);
	terminate(state.worker);
	state.worker = null;
}
function endAside(reason: "interrupted" | "stopped"): void {
	const { aside } = runner();
	if (!aside) return;
	if (aside.worker || reason === "stopped") aside.end ??= reason;
	terminate(aside.worker);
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
	endAside("interrupted"); // a request goes first
	await state.stopped;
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
	state.busy++;
	const result = state.line.then(() => runNow(name, input, limitMs));
	state.line = result.catch(() => undefined);
	try {
		return await result;
	} finally {
		state.busy--;
		state.lastEnd = Date.now();
		own?.release();
	}
}
export type AsideResult<T> = { state: "done"; output: T } | { state: "interrupted" | "stopped" | "waited" };
/**
 * Runs one item that no request must wait for. It starts after a time with no
 * request, and only when no other worker runs. A request stops it
 * ("interrupted"), and `endWork` too ("stopped"). With no such time until
 * `waitMs`, it does not start ("waited"). There is one call at a time.
 */
export async function runAside<K extends keyof Work>(name: K, input: Parameters<Work[K]>[0], limitMs: number, waitMs: number = SERVICE_LIMITS.asideWaitMs): Promise<AsideResult<ReturnType<Work[K]>>> {
	const state = runner();
	if (state.aside) throw new Error("The sync runs its side work one at a time");
	const aside: Aside = { worker: null, end: null };
	state.aside = aside;
	const lastStart = Date.now() + waitMs;
	try {
		while (!aside.end) {
			if (Date.now() > lastStart) return { state: "waited" };
			const wait = state.busy > 0 ? SERVICE_LIMITS.quietMs : state.lastEnd + SERVICE_LIMITS.quietMs - Date.now();
			if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait).unref());
			else {
				stopWorker();
				await state.stopped;
				if (state.busy === 0) break; // else a request came at this moment
			}
		}
		if (aside.end) return { state: aside.end };
		const worker = (aside.worker = startWorker());
		return { state: "done", output: await ask(worker, name, input, limitMs, () => terminate(worker)) };
	} catch (error) {
		if (aside.end) return { state: aside.end };
		throw error;
	} finally {
		terminate(aside.worker);
		if (state.aside === aside) state.aside = null;
	}
}
/** A new number after each `endWork`, for work with more than one item. */
export const workEnds = (): number => runner().ends;
/** Stops all work, and forgets what the worker keeps in memory. */
export function endWork(): void {
	runner().ends++;
	stopWorker();
	endAside("stopped");
}
