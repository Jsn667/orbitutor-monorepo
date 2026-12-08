/** Latency statistics for the performance budgets. */

/** Nearest-rank percentile (p in 0..100) of the samples. */
export function percentile(samples: readonly number[], p: number): number {
	if (samples.length === 0) throw new Error("percentile of no samples");
	if (p < 0 || p > 100) throw new Error(`percentile out of range: ${p}`);
	const sorted = [...samples].sort((a, b) => a - b);
	const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
	return sorted[rank - 1]!;
}

export interface Summary {
	n: number;
	min: number;
	p50: number;
	p95: number;
	max: number;
}

export function summarize(samples: readonly number[]): Summary {
	return { n: samples.length, min: Math.min(...samples), p50: percentile(samples, 50), p95: percentile(samples, 95), max: Math.max(...samples) };
}

/** Run `fn` `warmup` times unmeasured, then `n` times; returns the
 * millisecond durations (or the value `fn` returns, when it measures a
 * sub-span itself, e.g. time to first token). */
export async function measure(n: number, fn: (i: number) => Promise<number | void>, warmup = 2): Promise<number[]> {
	for (let i = 0; i < warmup; i++) await fn(-1 - i);
	const out: number[] = [];
	for (let i = 0; i < n; i++) {
		const t0 = performance.now();
		const own = await fn(i);
		out.push(typeof own === "number" ? own : performance.now() - t0);
	}
	return out;
}

/** Iterations per budget; E2E_PERF_N overrides (CI may raise it). */
export const PERF_N = Number(process.env.E2E_PERF_N ?? 20);
