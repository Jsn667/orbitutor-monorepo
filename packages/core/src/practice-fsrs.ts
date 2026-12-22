/**
 * FSRS-6, the spaced repetition model of Anki, for the practice of plan
 * steps (docs/practice/PLAN.md 4.3, ADR 0003).
 *
 * Settings: the 21 default weights, desired retention 0.9, no short-term
 * learning steps (all intervals are whole days), no fuzz. The formulas are
 * the published FSRS-6 formulas
 * (https://expertium.github.io/Algorithm.html). They give the same values as
 * ts-fsrs 6.0.1 with the model "fsrs-6" and enableShortTerm false
 * (packages/server/tests/practice-fsrs.test.ts), and `scheduleReview` gives
 * the scheduled days of its long-term scheduler. This file does not use
 * ts-fsrs: its version 6 has an async scheduler factory and adds about
 * 1.6 MB to the phone bundle, and the formulas are short.
 *
 * Pure: no `node:` import, no clock. The callers give the elapsed days.
 */

/** The FSRS-6 default weights w0 to w20. */
export const FSRS6_WEIGHTS: readonly number[] = Object.freeze([
	0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014,
	1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
]);

/** The target recall chance at the due date. */
export const DESIRED_RETENTION = 0.9;
/** The longest interval in days. */
export const MAXIMUM_INTERVAL_DAYS = 36500;

/** FSRS grades: Again 1, Hard 2, Good 3. Easy (4) is not used: the model
 *  grades, not the learner (PLAN.md 4.4). */
export type FsrsGrade = 1 | 2 | 3;

/** The memory state of one step. */
export interface MemoryState {
	/** Days until the recall chance falls to 0.9. */
	stability: number;
	/** 1 (easy) to 10 (hard). */
	difficulty: number;
}

const W = FSRS6_WEIGHTS as readonly number[] & { length: 21 };
const S_MIN = 0.001;
const DECAY = -W[20]!;
/** 0.9^(1/decay) - 1, rounded as in the reference. */
const FACTOR = round8(Math.exp(Math.log(0.9) / DECAY) - 1);
const EASY = 4;

function round8(value: number): number {
	return Math.round(value * 1e8) / 1e8;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

/** The recall chance after `elapsedDays` (fractional) with `stability`. */
export function retrievability(elapsedDays: number, stability: number): number {
	return round8(Math.pow(1 + (FACTOR * elapsedDays) / stability, DECAY));
}

/** The interval in whole days for the desired retention: 1 to 36500. */
export function nextInterval(stability: number): number {
	const days = Math.round((stability / FACTOR) * (Math.pow(DESIRED_RETENTION, 1 / DECAY) - 1));
	return clamp(days, 1, MAXIMUM_INTERVAL_DAYS);
}

function initDifficulty(grade: number): number {
	return round8(W[4]! - Math.exp((grade - 1) * W[5]!) + 1);
}

function nextDifficulty(difficulty: number, grade: FsrsGrade): number {
	const delta = -W[6]! * (grade - 3);
	const damped = difficulty + round8((delta * (10 - difficulty)) / 9);
	const reverted = round8(W[7]! * initDifficulty(EASY) + (1 - W[7]!) * damped);
	return clamp(reverted, 1, 10);
}

function recallStability(difficulty: number, stability: number, recall: number, grade: FsrsGrade): number {
	const hardPenalty = grade === 2 ? W[15]! : 1;
	const growth = Math.exp(W[8]!) * (11 - difficulty) * Math.pow(stability, -W[9]!) * (Math.exp((1 - recall) * W[10]!) - 1) * hardPenalty;
	return round8(clamp(stability * (1 + growth), S_MIN, MAXIMUM_INTERVAL_DAYS));
}

function forgetStability(difficulty: number, stability: number, recall: number): number {
	const value = W[11]! * Math.pow(difficulty, -W[12]!) * (Math.pow(stability + 1, W[13]!) - 1) * Math.exp((1 - recall) * W[14]!);
	return round8(clamp(value, S_MIN, MAXIMUM_INTERVAL_DAYS));
}

/**
 * The state after one review. `state` null is a step with no review yet.
 * `elapsedDays` is the whole days since the last review (ignored for the
 * first review).
 */
export function nextMemoryState(state: MemoryState | null, elapsedDays: number, grade: FsrsGrade): MemoryState {
	if (state === null) {
		return { difficulty: clamp(initDifficulty(grade), 1, 10), stability: clamp(W[grade - 1]!, S_MIN, MAXIMUM_INTERVAL_DAYS) };
	}
	if (elapsedDays < 0) throw new RangeError(`The elapsed days cannot be negative: ${elapsedDays}`);
	const recall = retrievability(elapsedDays, state.stability);
	// Without short-term steps a miss never raises the stability.
	const stability =
		grade === 1
			? clamp(state.stability, S_MIN, forgetStability(state.difficulty, state.stability, recall))
			: recallStability(state.difficulty, state.stability, recall, grade);
	return { difficulty: nextDifficulty(state.difficulty, grade), stability };
}

/** The state and the scheduled days after one review. */
export interface ScheduledReview {
	memory: MemoryState;
	intervalDays: number;
}

/**
 * One review as the FSRS long-term scheduler gives it: the next state, and
 * an interval that keeps Again < Hard < Good by at least one day (the same
 * rule as ts-fsrs without short-term steps). For a new step, Good is thus
 * 3 days, not round(S0 Good) = 2.
 */
export function scheduleReview(state: MemoryState | null, elapsedDays: number, grade: FsrsGrade): ScheduledReview {
	const memories = ([1, 2, 3] as const).map((g) => nextMemoryState(state, elapsedDays, g));
	const again = nextInterval(memories[0]!.stability);
	const hard = Math.min(Math.max(nextInterval(memories[1]!.stability), again + 1), MAXIMUM_INTERVAL_DAYS);
	const good = Math.min(Math.max(nextInterval(memories[2]!.stability), hard + 1), MAXIMUM_INTERVAL_DAYS);
	return { memory: memories[grade - 1]!, intervalDays: [again, hard, good][grade - 1]! };
}
