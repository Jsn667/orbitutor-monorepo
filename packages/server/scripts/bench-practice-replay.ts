/**
 * Measures the replay of the review ledger (ADR 0003: target under 50 ms
 * for 10,000 lines on the owner's Mac). Run:
 *
 *   npx tsx scripts/bench-practice-replay.ts [lines] [runs]
 *
 * The ledger is synthetic: one `completed` event for each of `lines / 5`
 * steps in 100 lessons over one year, then 4 reviews for each step with
 * growing gaps and mixed grades. It measures the text parse plus the replay
 * (what each read of GET /api/practice/steps does after the file read), and
 * the replay alone. It prints the median, the 95th percentile and the
 * slowest run in ms, after 5 warm-up runs.
 */
import { performance } from "node:perf_hooks";
import { DAY_MS, parseLedgerText, replayLedger, serializePracticeEvent, type PracticeEvent } from "@orbitutor/core/practice-ledger";

const lines = Number(process.argv[2] ?? 10_000);
const runs = Number(process.argv[3] ?? 50);
const start = Date.UTC(2026, 0, 1);
const grades = ["good", "good", "hard", "again", "good"] as const;

const events: PracticeEvent[] = [];
const steps = Math.floor(lines / 5);
for (let i = 0; i < steps; i += 1) {
	const lessonChatId = `chat_${(i % 100).toString(36)}_lesson`;
	const stepId = `step-${i}`;
	let at = start + (i % 300) * DAY_MS;
	events.push({ type: "completed", lessonChatId, stepId, at: new Date(at).toISOString() });
	for (let r = 0; r < 4; r += 1) {
		at += (1 + r * 3) * DAY_MS;
		events.push({ type: "review", lessonChatId, stepId, practiceChatId: `chat_p${i}_${r}`, grade: grades[(i + r) % grades.length]!, at: new Date(at).toISOString() });
	}
}
const text = events.map((e) => `${serializePracticeEvent(e)}\n`).join("");

function measure(label: string, body: () => unknown): void {
	for (let i = 0; i < 5; i += 1) body();
	const times: number[] = [];
	for (let i = 0; i < runs; i += 1) {
		const t0 = performance.now();
		body();
		times.push(performance.now() - t0);
	}
	times.sort((a, b) => a - b);
	const at = (q: number) => times[Math.min(times.length - 1, Math.floor(q * times.length))]!.toFixed(2);
	console.log(`${label}: median ${at(0.5)} ms, p95 ${at(0.95)} ms, max ${times.at(-1)!.toFixed(2)} ms (${runs} runs)`);
}

console.log(`${events.length} ledger lines, ${(text.length / 1024).toFixed(0)} KiB, ${steps} steps`);
measure("parse + replay", () => replayLedger(parseLedgerText(text).events));
measure("replay only", () => replayLedger(events));
