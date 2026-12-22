/**
 * Measures the worst case of `GET /api/practice/due` (ADR 0003, amendment of
 * slice L3): every lesson has a due step, because the learner never
 * practiced. Run:
 *
 *   npx tsx scripts/bench-practice-due.ts [lessons] [KiB per lesson] [runs]
 *
 * It makes synthetic lessons in a temporary data folder and removes the
 * folder at the end. It prints the first read, and then the median, the
 * 95th percentile and the slowest of the next reads in ms.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DAY_MS } from "@orbitutor/core/practice-ledger";
import type { LhMessage } from "@orbitutor/core/native-messages";

const lessons = Number(process.argv[2] ?? 100);
const kib = Number(process.argv[3] ?? 300);
const runs = Number(process.argv[4] ?? 30);
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-bench-due-"));
process.env.LH_DATA_DIR = directory;
try {
	const { chatStore } = await import("../src/store/chats.ts");
	const { practiceReviewStore } = await import("../src/store/practice-reviews.ts");
	const { duePracticeSteps } = await import("../src/server/practice.ts");
	const now = Date.now();
	const text = "A sentence of a lesson with \"quotes\" and a formula x^2. ".repeat(36);
	for (let i = 0; i < lessons; i += 1) {
		const { id } = chatStore.createChat(`Lesson ${i}`);
		const nodes = Array.from({ length: 10 }, (_, n) => ({ id: `s${n}`, title: `Step ${n}`, summary: "One line about the step." }));
		chatStore.saveTree(id, { nodes, edges: [], version: 1 });
		const messages = Array.from({ length: Math.ceil((kib * 1024) / text.length) }, (_, m) => ({ id: `m${m}`, role: "assistant", timestamp: now, content: [{ type: "text", text }] }));
		chatStore.saveMessages(id, messages as unknown as LhMessage[]);
		practiceReviewStore.appendEvents(nodes.map((node) => ({ type: "completed", lessonChatId: id, stepId: node.id, at: new Date(now - 9 * DAY_MS).toISOString() })));
	}
	practiceReviewStore.appendEvents([{ type: "backfill", version: 1, at: new Date(now).toISOString() }]);
	const read = () => {
		const t0 = performance.now();
		const { steps } = duePracticeSteps(practiceReviewStore, chatStore, now);
		if (steps.length !== lessons * 10) throw new Error(`expected ${lessons * 10} steps, got ${steps.length}`);
		return performance.now() - t0;
	};
	const first = read();
	const times = Array.from({ length: runs }, read).sort((a, b) => a - b);
	const at = (q: number) => times[Math.min(runs - 1, Math.floor(q * runs))]!.toFixed(1);
	console.log(`${lessons} lessons of ${kib} KiB: first ${first.toFixed(1)} ms, then median ${at(0.5)} ms, p95 ${at(0.95)} ms, max ${at(1)} ms (${runs} reads)`);
} finally {
	fs.rmSync(directory, { recursive: true, force: true });
}
