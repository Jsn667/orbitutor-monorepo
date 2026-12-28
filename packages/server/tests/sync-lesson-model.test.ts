/**
 * The property test of the lesson rules (ADR 0005): the fixed sequences and the
 * random runs of the model, with the real functions of `@orbitutor/core/sync/lesson`.
 *
 * A long run: `npm run test:sync -w @orbitutor/server`. `SYNC_RUNS` is the number
 * of random runs, `SYNC_SEED` is the first seed and `SYNC_FAULT_RUNS` is the
 * maximum for each fault.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { randomRun } from "./helpers/sync-random.ts";
import { SEQUENCES } from "./helpers/sync-sequences.ts";
import type { Faults } from "./helpers/sync-world.ts";

const RUNS = Number(process.env.SYNC_RUNS ?? 200);
const FIRST_SEED = Number(process.env.SYNC_SEED ?? 0);
const FAULT_RUNS = Number(process.env.SYNC_FAULT_RUNS ?? 300);

/** Each entry turns one rule off. A fault with a sequence must fail it each time. */
const FAULTS: Record<string, { faults: Faults; sequence?: string }> = {
	"the computer's version keeps the id": { faults: { computerKeepsId: true } },
	"a copy has its own practice results": { faults: { copyLedger: true } },
	"a failed reply counts as a message": { faults: { machineCounts: true } },
	"the longer version wins": { faults: { longerWins: true } },
	"the mirror writes synced lessons": { faults: { mirrorWrites: true } },
	"a delete ignores newer messages": { faults: { bluntDelete: true } },
	"a delete from the other device is final": { faults: { noTrash: true }, sequence: "a computer that deletes all lessons" },
	"the days of the Trash start before the notice": { faults: { noNotice: true }, sequence: "the learner does not open the app for a long time" },
	"a restore adds a marker message": { faults: { markerMessage: true }, sequence: "restore, and the lesson continues on the computer" },
	"a name belongs to a record id": { faults: { titleById: true }, sequence: "the computer's version of a conflict is deleted" },
	"a number can be only a little higher": { faults: { numbers: "limit" }, sequence: "a phone was used alone, with many new names" },
	"a number does not use the clock": { faults: { numbers: "counter" }, sequence: "a new name after a restored backup" },
	"a device takes the content of the other one": { faults: { replaceContent: true }, sequence: "a computer sends false text for the same messages" },
	"a longer false version replaces the Trash": { faults: { replaceContent: true }, sequence: "a computer deletes a lesson and sends a longer false one" },
	"a known delete record can change": { faults: { replaceRecord: true }, sequence: "a device changes a known delete record" },
	"a number has no maximum": { faults: { numbers: "open" }, sequence: "a hostile phone sends the largest number" },
	"the files of a family have no common first file": { faults: { noJournal: true }, sequence: "a crash after each file of a family" },
};

describe("the lesson rules in the fixed sequences of the model", () => {
	for (const [name, sequence] of Object.entries(SEQUENCES)) it(name, () => assert.equal(sequence({}), null));
});

describe("each faulty rule breaks a promise", () => {
	for (const [name, { faults, sequence }] of Object.entries(FAULTS))
		it(name, () => {
			if (sequence) return assert.notEqual(SEQUENCES[sequence]!(faults), null);
			for (let seed = 0; seed < FAULT_RUNS; seed++) if (randomRun(seed, faults) !== null) return;
			assert.fail(`no random run of ${FAULT_RUNS} found this fault`);
		});
});

describe("the lesson rules in random runs", () => {
	it(`keep each promise (${RUNS} runs from the seed ${FIRST_SEED})`, () => {
		for (let seed = FIRST_SEED; seed < FIRST_SEED + RUNS; seed++) assert.equal(randomRun(seed), null, `seed ${seed}`);
	});
});
