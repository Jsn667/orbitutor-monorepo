/** The workers of the sync share the memory of the server (ADR 0005, S4), so only one of them can run at a time. The map work waits for the requests. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import type { Worker } from "node:worker_threads";
import { subscribe } from "@orbitutor/core/events";
import { iso } from "./helpers/sync-records.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-workers-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");

/** Each worker of the sync, and the largest sum of the memory limits at one time. */
const live = new Set<Worker>();
let started = 0;
let largest = 0;
process.on("worker", (worker: Worker) => {
	if (worker.threadName !== "sync") return; // the compiler of the test tool also has a worker
	started++;
	live.add(worker);
	largest = Math.max(largest, [...live].reduce((sum, one) => sum + (one.resourceLimits?.maxOldGenerationSizeMb ?? 0), 0));
	worker.once("exit", () => live.delete(worker));
});

const { getShared, manifest, postShared, wipe } = await import("./helpers/sync-service.ts");
const { stores } = await import("../src/server/stores.ts");
const { endWork, runAside, runWork } = await import("../src/server/sync/run-work.ts");
const { SERVICE_LIMITS } = await import("../src/server/sync/limits.ts");
const { placeNewIdeas } = await import("../src/server/sync/shared.ts");
const { startTrash } = await import("../src/server/trash.ts");
const { graphStore } = stores;

const T = iso(Date.now() - 1_000_000);
const NOTE = "src_0123456789ab";
const idea = (n: number) => ({ id: `n_${String(n).padStart(12, "0")}`, name: `Idea ${n}`, statement: `Statement ${n}.`, aliases: [], createdAt: T, provenance: [{ chatId: NOTE, messageId: "" }] });
const graph = (count: number) => ({ nodes: Array.from({ length: count }, (_, n) => idea(n)), chains: [], coverage: [], checkpoints: [], notes: [{ id: NOTE, filePath: "Biology.md", importedAt: T }] });
const send = async (count: number) => assert.equal((await postShared("graph", graph(count))).status, 200);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(isTrue: () => boolean, what: string): Promise<void> {
	for (let i = 0; i < 750 && !isTrue(); i++) await pause(20);
	assert.ok(isTrue(), `${what}. Workers: ${live.size} now, ${started} started`);
}
const allPlaced = (count: number) => () => {
	const places = graphStore.readPositions();
	return Array.from({ length: count }, (_, n) => idea(n).id).every((id) => places[id] !== undefined);
};
const worker = () => [...live].at(-1)!;

beforeEach(() => {
	wipe(root);
	largest = 0;
});
afterEach(async () => {
	endWork();
	await until(() => live.size === 0, "no worker stays");
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

describe("the memory of the workers", () => {
	it("a request during the map work: the sum of the limits stays in the limit, and each idea gets its place later", async () => {
		await send(1_500);
		const before = started;
		await until(() => started > before, "the map work starts");
		assert.equal((await getShared("organization")).status, 200);
		assert.equal(allPlaced(1_500)(), false, "the answer came before the places");
		await until(allPlaced(1_500), "each idea has a place");
		assert.ok(largest > 0 && largest <= SERVICE_LIMITS.workerMemory, `${largest} MB`);
		assert.equal(SERVICE_LIMITS.workerMemory, 2_048);
	});
	it("a second call during the map work is refused, and the first one ends as usual", async () => {
		await send(3);
		const first = runAside("placeIdeas", { isQuick: false }, SERVICE_LIMITS.placesMs);
		await assert.rejects(runAside("placeIdeas", { isQuick: false }, SERVICE_LIMITS.placesMs), /one at a time/);
		assert.equal((await first).state, "done");
	});
	it("a request at the moment when the map work starts goes first, and both end as usual", async () => {
		await send(3);
		endWork();
		await until(() => live.size === 0, "the workers stop");
		assert.equal((await getShared("organization")).status, 200);
		let request: Promise<unknown> | undefined;
		worker().once("exit", () => { request = runWork("lacksPlaces", undefined); });
		const result = await runAside("placeIdeas", { isQuick: false }, SERVICE_LIMITS.placesMs);
		assert.deepEqual([await request, result.state], [true, "done"]);
	});
	it("the end of the work stops the worker of the requests and the map work, and no worker starts after it", async () => {
		await send(3);
		assert.equal(live.size, 1);
		const waiting = runAside("placeIdeas", { isQuick: false }, SERVICE_LIMITS.placesMs);
		endWork();
		assert.equal((await waiting).state, "stopped");
		await until(() => live.size === 0, "the worker of the requests stops");
		const count = started;
		await send(1_500);
		const before = started;
		await until(() => started > before, "the map work starts");
		endWork();
		await until(() => live.size === 0, "the map work stops");
		await pause(SERVICE_LIMITS.quietMs + 500);
		assert.deepEqual([live.size, started > count, started - before], [0, true, 1]);
	});
});

it("the end of the work directly after an error in the map work: no worker starts for the simple places", async () => {
	await send(1_500);
	const before = started;
	await until(() => started > before, "the map work starts");
	const map = worker();
	map.once("exit", () => endWork());
	await map.terminate();
	await pause(500);
	assert.deepEqual([live.size, started - before], [0, 1]);
});

describe("the map work that cannot end", () => {
	it("a worker that stops, for example without memory: no idea goes away, and each one gets a simple place", async () => {
		await send(1_500);
		const before = started;
		await until(() => started > before, "the map work starts");
		await worker().terminate();
		await until(allPlaced(1_500), "each idea has a place");
		assert.equal(graphStore.readNodes().length, 1_500);
	});
	it("requests that stop it again and again: each idea still gets a place", async () => {
		await send(1_500);
		for (let i = 0; i < 3; i++) {
			const before = started;
			await until(() => started > before, "the map work starts");
			assert.equal(allPlaced(1_500)(), false, `after ${i} stops, the map work tries again`);
			assert.equal((await getShared("organization")).status, 200);
		}
		await until(allPlaced(1_500), "each idea has a place");
	});
	it("requests with no pause: the map work does not wait for all time, and each idea gets a simple place", async () => {
		await send(1_500);
		endWork();
		await pause(100);
		let isRunning = true;
		const requests = (async () => {
			while (isRunning) {
				assert.equal((await getShared("organization")).status, 200);
				await pause(500);
			}
		})();
		try {
			const work = placeNewIdeas({ ...SERVICE_LIMITS, asideWaitMs: 3_000 });
			await Promise.race([work, pause(12_000)]);
			assert.ok(allPlaced(1_500)(), "each idea has a place while the requests go on");
		} finally {
			isRunning = false;
			await requests;
		}
	});
	it("the learner adds an idea during the map work: the old places are not saved, and the new idea gets one too", async () => {
		await send(1_500);
		const before = started;
		await until(() => started > before, "the map work starts");
		// The answer of the worker is here, and the places are not saved yet.
		worker().on("message", (response?: { id?: number }) => { if (response?.id !== undefined && graphStore.readNodes().length === 1_500) graphStore.appendNode(idea(1_500)); });
		await until(allPlaced(1_501), "each idea has a place");
	});
	it("the open map reads the graph again after a merge and after the places", async () => {
		const seen: number[] = [];
		const stop = subscribe((event) => { if (event.type === "activity-changed") seen.push(Object.keys(graphStore.readPositions()).length); });
		await send(3);
		assert.deepEqual(seen, [0], "after the merge");
		await until(allPlaced(3), "each idea has a place");
		stop();
		assert.deepEqual(seen, [0, 3], "after the places");
	});
	it("a stop of the app before the places: the next start of the app gives them", async (t) => {
		await send(3);
		endWork();
		await pause(100);
		assert.equal(allPlaced(3)(), false);
		t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
		const stop = startTrash();
		t.mock.timers.tick(31_000);
		t.mock.timers.reset();
		await until(allPlaced(3), "each idea has a place");
		stop();
	});
	it("a stop of the app before the places: the next pass finds the ideas with no place, and then it has no work", async () => {
		await send(3);
		endWork();
		await pause(100);
		assert.equal(allPlaced(3)(), false);
		await placeNewIdeas();
		assert.ok(allPlaced(3)());
		const places = graphStore.readPositions();
		const before = started;
		await placeNewIdeas();
		assert.deepEqual([graphStore.readPositions(), started - before <= 1], [places, true]);
		assert.equal((await manifest()).status, 200);
		assert.equal(await runWork("lacksPlaces", undefined), false);
	});
});
