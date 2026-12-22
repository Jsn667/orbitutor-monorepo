/**
 * FSRS-6 in packages/core (practice-fsrs.ts), checked against reference
 * values. The reference values come from ts-fsrs 6.0.1 (MIT), model
 * "fsrs-6", default weights, enableShortTerm false, desired retention 0.9.
 * The intervals are the scheduled days of its long-term scheduler (no fuzz),
 * which keeps Again < Hard < Good by at least one day.
 * They were made once with that package in a scratch folder; this repo does
 * not depend on ts-fsrs (docs/practice/PLAN.md 4.3, PR text of slice L1).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	FSRS6_WEIGHTS,
	type FsrsGrade,
	type MemoryState,
	nextInterval,
	nextMemoryState,
	retrievability,
	scheduleReview,
} from "@orbitutor/core/practice-fsrs";

type Step = { grade: FsrsGrade; t: number; stability: number; difficulty: number; interval: number };

const REFERENCE: Record<string, Step[]> = {
	goodChain: [
		{ grade: 3, t: 0, stability: 2.3065, difficulty: 2.11810397, interval: 3 },
		{ grade: 3, t: 3, stability: 13.82690327, difficulty: 2.11121424, interval: 14 },
		{ grade: 3, t: 8, stability: 42.06295792, difficulty: 2.1043314, interval: 42 },
		{ grade: 3, t: 20, stability: 102.9590338, difficulty: 2.09745544, interval: 103 },
	],
	hardThenGood: [
		{ grade: 2, t: 0, stability: 1.2931, difficulty: 5.11217071, interval: 2 },
		{ grade: 3, t: 2, stability: 6.57470191, difficulty: 5.10228691, interval: 7 },
		{ grade: 3, t: 5, stability: 19.05078799, difficulty: 5.09241299, interval: 19 },
	],
	againFirst: [
		{ grade: 1, t: 0, stability: 0.212, difficulty: 6.4133, interval: 1 },
		{ grade: 3, t: 1, stability: 1.88678762, difficulty: 6.40211507, interval: 3 },
		{ grade: 3, t: 1, stability: 4.47481716, difficulty: 6.39094132, interval: 4 },
	],
	lapse: [
		{ grade: 3, t: 0, stability: 2.3065, difficulty: 2.11810397, interval: 3 },
		{ grade: 3, t: 3, stability: 13.82690327, difficulty: 2.11121424, interval: 14 },
		{ grade: 1, t: 10, stability: 1.66614073, difficulty: 7.39223814, interval: 2 },
		{ grade: 3, t: 1, stability: 3.68903509, difficulty: 7.38007427, interval: 4 },
	],
	sameDay: [
		{ grade: 3, t: 0, stability: 2.3065, difficulty: 2.11810397, interval: 3 },
		{ grade: 3, t: 0, stability: 2.3065, difficulty: 2.11121424, interval: 3 },
		{ grade: 2, t: 0, stability: 2.3065, difficulty: 4.74828477, interval: 2 },
	],
	overdue: [
		{ grade: 3, t: 0, stability: 2.3065, difficulty: 2.11810397, interval: 3 },
		{ grade: 3, t: 30, stability: 37.42063886, difficulty: 2.11121424, interval: 37 },
	],
	hardRecall: [
		{ grade: 3, t: 0, stability: 2.3065, difficulty: 2.11810397, interval: 3 },
		{ grade: 2, t: 3, stability: 9.23487052, difficulty: 4.75285849, interval: 9 },
		{ grade: 3, t: 4, stability: 20.42061136, difficulty: 4.743334, interval: 20 },
	],
};

const close = (actual: number, expected: number, what: string) =>
	assert.ok(Math.abs(actual - expected) < 1e-6, `${what}: ${actual} is not ${expected}`);

describe("FSRS-6 (default weights, no short-term steps)", () => {
	it("has the 21 published default weights", () => {
		assert.equal(FSRS6_WEIGHTS.length, 21);
		assert.equal(FSRS6_WEIGHTS[0], 0.212);
		assert.equal(FSRS6_WEIGHTS[20], 0.1542);
	});

	for (const [name, steps] of Object.entries(REFERENCE)) {
		it(`matches the reference states and intervals: ${name}`, () => {
			let state: MemoryState | null = null;
			for (const [i, step] of steps.entries()) {
				const next = scheduleReview(state, step.t, step.grade);
				assert.deepEqual(next.memory, nextMemoryState(state, step.t, step.grade));
				state = next.memory;
				close(state.stability, step.stability, `${name}[${i}] stability`);
				close(state.difficulty, step.difficulty, `${name}[${i}] difficulty`);
				assert.equal(next.intervalDays, step.interval, `${name}[${i}] interval`);
			}
		});
	}

	it("matches the reference forgetting curve", () => {
		const cases: Array<[number, number, number]> = [
			[0, 1, 1],
			[1, 1, 0.9],
			[3, 3.17, 0.90374185],
			[10, 2.3, 0.77409409],
			[0.5, 0.212, 0.83137944],
		];
		for (const [t, s, r] of cases) close(retrievability(t, s), r, `R(${t}, ${s})`);
	});

	it("never schedules less than 1 day or more than 36500 days", () => {
		assert.equal(nextInterval(0.001), 1);
		assert.equal(nextInterval(0.6), 1);
		assert.equal(nextInterval(36500), 36500);
		assert.equal(nextInterval(1e9), 36500);
	});

	it("keeps difficulty between 1 and 10", () => {
		let state: MemoryState | null = null;
		for (let i = 0; i < 30; i += 1) state = nextMemoryState(state, 1, 1);
		assert.ok(state!.difficulty <= 10);
		assert.ok(state!.difficulty > 9.9, "many misses push difficulty to the top");
		let easy: MemoryState | null = null;
		for (let i = 0; i < 30; i += 1) easy = nextMemoryState(easy, 1, 3);
		assert.ok(easy!.difficulty >= 1);
	});

	it("never raises stability after a miss", () => {
		const before = { stability: 50, difficulty: 5 };
		const after = nextMemoryState(before, 60, 1);
		assert.ok(after.stability < before.stability);
	});

	it("refuses a negative elapsed time", () => {
		assert.throws(() => nextMemoryState({ stability: 2, difficulty: 5 }, -1, 3), /elapsed/);
	});
});
