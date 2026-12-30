/**
 * What all lessons share (ADR 0005, section 6): the knowledge graph and the
 * folders from a phone and to a phone, and the practice ledger to a phone.
 *
 * It has the steps of a lesson (`lessons.ts`): the worker merges and writes
 * ready files, the server gives them their names with no `await`, and the worker
 * reads the result again for the answer.
 */
import { emit } from "@orbitutor/core/events";
import { registryState } from "../../agent/registry-scope.ts";
import { extractionStatuses } from "../../agent/subagents/extraction.ts";
import { readyFolder, removeReady } from "../../store/sync-commit.ts";
import { countGrowth, limitFor, type Growth } from "../../store/sync-received.ts";
import type { Position } from "@orbitutor/core/contracts";
import type { GraphMergeAnswer } from "../../store/graph-sync.ts";
import { ensurePracticeBackfill } from "../practice.ts";
import { stores } from "../stores.ts";
import { SyncServiceError } from "./answers.ts";
import { SERVICE_LIMITS } from "./limits.ts";
import { checkPaired } from "./request.ts";
import { runAside, runWork, takePlace, workEnds } from "./run-work.ts";
import type { FoldersState, GraphState, SharedInput, SharedProblem } from "./work-shared.ts";
import type { RefusalCode } from "@orbitutor/core/sync/index";

const TRIES = 3;

/** An extraction writes to the graph for minutes. The graph waits for its end. */
export const isGraphBusy = (): boolean => extractionStatuses().length > 0;
const checkGraph = (): void => {
	if (isGraphBusy()) throw new SyncServiceError("graph-busy");
};

function problemOf(output: { state: SharedProblem | "too-large" } | { state: "refused"; reason: RefusalCode }): SyncServiceError {
	if (output.state !== "refused") return new SyncServiceError(output.state === "too-large" ? "too-large" : output.state === "newer" ? "shared-newer" : "shared-unreadable");
	const { reason } = output;
	return new SyncServiceError(reason === "too-large" || reason === "too-many" ? "too-large" : "bad-body", { reason });
}

/** The limits come before the save, as for a lesson. */
function checkLimit(growth: Growth, now: number): void {
	const limit = limitFor(growth, now);
	if (limit) throw new SyncServiceError(`${limit}-limit`);
}

/** `prepare` runs in the worker. `save` gives false when the files changed after it, and then both run again. */
async function inTries<T>(input: Pick<SharedInput, "body" | "carrier">, prepare: (input: SharedInput) => Promise<T>, save: (prepared: T, now: number) => boolean): Promise<T> {
	const now = Date.now();
	for (let tries = 0; tries < TRIES; tries++) {
		const folder = readyFolder();
		try {
			const prepared = await prepare({ ...input, now, folder });
			checkPaired(input.carrier);
			if (save(prepared, now)) return prepared;
		} finally {
			removeReady(folder);
		}
	}
	throw new SyncServiceError("try-later");
}

/** The two steps of a request have their places before the save. Else a saved graph could get "try-later". */
async function withPlace<T>(work: (place: ReturnType<typeof takePlace>) => Promise<T>): Promise<T> {
	const place = takePlace();
	try {
		return await work(place);
	} finally {
		place.release();
	}
}

// ─── The graph ───────────────────────────────────────────────────────────────

/** From the first graph request, no extraction erases an argument (`keepsRedundantChains`). */
function startGraph(): void {
	checkGraph();
	try {
		stores.syncStore.startGraphSync();
	} catch (error) {
		console.error("[sync] the graph sync cannot start:", error);
		throw new SyncServiceError("shared-unreadable");
	}
}

export const receiveGraph = (body: Uint8Array, carrier: string): Promise<GraphMergeAnswer & GraphState> => withPlace(async (place) => {
	startGraph();
	const prepared = await inTries({ body, carrier }, (input) => runWork("mergeGraph", input, SERVICE_LIMITS.graphMs), (output, now) => {
		if (output.state !== "ready") throw problemOf(output);
		checkGraph();
		checkLimit(output.growth, now);
		return stores.syncStore.commitGraph(output.write, output.growth, now);
	});
	if (prepared.state !== "ready") throw problemOf(prepared);
	const state = await runWork("hashGraph", undefined, undefined, place);
	if (state.state !== "ok") throw problemOf(state);
	// The phone does not wait for the map: with very many ideas, it needs seconds.
	if (prepared.write.files.length > 0) void placeNewIdeas();
	return { ...prepared.answer, hash: state.hash, cut: state.cut };
});

interface Placing {
	isRunning: boolean;
	/** New ideas came during the work. */
	isStale: boolean;
}
const placing = (): Placing => registryState("__lhSyncPlacing", (): Placing => ({ isRunning: false, isStale: false }));

/** It never throws. One run at a time: ideas that come during a run get one more run after it. */
export async function placeNewIdeas({ asideWaitMs }: { asideWaitMs: number } = SERVICE_LIMITS): Promise<void> {
	const state = placing();
	state.isStale = true;
	if (state.isRunning) return;
	state.isRunning = true;
	try {
		while (state.isStale) {
			state.isStale = false;
			await placeOnce(asideWaitMs);
		}
	} finally {
		state.isRunning = false;
	}
}
/** `false`: the graph or the map changed during the work, so the places are old. */
function savePlaces(places: Record<string, Position> | null, before: string): boolean {
	if (!places || placesStamp() !== before) return false;
	stores.graphStore.writePositions(places);
	emit("activity-changed", {}); // the open map reads the graph again
	return true;
}
const placesStamp = (): string => `${stores.syncStore.graphStamp()} ${JSON.stringify(stores.graphStore.readPositions())}`;
/** After an error, a stop by its limits or too many requests, also with no time between them, the ideas get simple places. Thus no idea stays without a place. */
async function placeOnce(waitMs: number): Promise<void> {
	const ends = workEnds();
	const isEnded = () => workEnds() !== ends;
	try {
		for (let i = 0; i < SERVICE_LIMITS.placesTries; i++) {
			if (!(await runWork("lacksPlaces", undefined)) || isEnded()) return;
			const before = placesStamp();
			const result = await runAside("placeIdeas", { isQuick: false }, SERVICE_LIMITS.placesMs, waitMs).catch((error: unknown) => {
				console.error("[sync] the new ideas get simple places on the map:", error);
				return null;
			});
			if (isEnded()) return;
			if (result === null || result.state === "waited") break;
			if (result.state === "done" && savePlaces(result.output, before)) return;
		}
		for (let i = 0; i < SERVICE_LIMITS.placesTries; i++) {
			const before = placesStamp();
			if (savePlaces(await runWork("placeIdeas", { isQuick: true }), before) || isEnded()) return;
		}
	} catch (error) {
		console.error("[sync] the new ideas have no place on the map yet:", error); // the next pass of `startTrash` tries again
	}
}

export async function sendGraph(): Promise<Uint8Array> {
	startGraph();
	const read = await runWork("readGraph", undefined, SERVICE_LIMITS.graphMs);
	if (read.state !== "ok") throw problemOf(read);
	return read.body;
}

// ─── The folders ─────────────────────────────────────────────────────────────

export const receiveFolders = (body: Uint8Array, carrier: string): Promise<{ full: number; early: boolean } & FoldersState> => withPlace(async (place) => {
	const prepared = await inTries({ body, carrier }, (input) => runWork("mergeFolders", input), (output, now) => {
		if (output.state !== "ready") throw problemOf(output);
		const growth = { bytes: output.bytes, lessons: 0, deletes: 0 };
		checkLimit(growth, now);
		// The count is before the save: with a full disk, no data comes in that does not count.
		countGrowth(growth, now);
		let isSaved = false;
		try {
			isSaved = stores.syncStore.commitOrganization(output.write);
		} finally {
			if (!isSaved) countGrowth(growth, now, true);
		}
		return isSaved;
	});
	if (prepared.state !== "ready") throw problemOf(prepared);
	const state = await runWork("hashFolders", undefined, undefined, place);
	if (state.state !== "ok") throw problemOf(state);
	return { full: prepared.full, early: prepared.early, hash: state.hash, placesLeftOut: state.placesLeftOut };
});

export async function sendFolders(): Promise<Uint8Array> {
	const read = await runWork("readFolders", undefined);
	if (read.state !== "ok") throw problemOf(read);
	return read.body;
}

// ─── The practice ledger ─────────────────────────────────────────────────────

export async function sendLedger(): Promise<Uint8Array> {
	// The old lessons of this computer have no lines before the first use of the practice.
	ensurePracticeBackfill(stores.practiceReviewStore, stores.chatStore);
	const read = await runWork("readLedger", undefined);
	if (read.state !== "ok") throw problemOf(read);
	return read.body;
}
