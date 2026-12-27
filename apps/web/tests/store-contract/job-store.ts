/**
 * JobStore semantics, run against every adapter. The first two cases moved
 * from tests/jobs.test.ts ("job store").
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { subscribe } from "@orbitutor/core/events";
import type { ContractSession } from "./chat-job-plugin-harness.ts";

export function jobStoreCases(open: () => Promise<ContractSession>): void {
	describe("job store", () => {
		it("create → get → update → list round-trips", async () => {
			const { jobStore } = await open();
			const job = jobStore.createJob({ kind: "research", chatId: "chat_storetest", toolCallId: "call-store" });

			assert.match(job.id, /^job_/);
			assert.equal(job.status, "running");
			assert.equal(job.activity, "starting");

			const loaded = jobStore.getJob(job.id)!;
			assert.equal(loaded.toolCallId, "call-store");
			assert.equal(loaded.kind, "research");

			const updated = jobStore.updateJob(job.id, { activity: 'web_search: "test"', status: "done", result: { brief: "b" } })!;
			assert.equal(updated.activity, 'web_search: "test"');
			assert.equal(updated.status, "done");
			assert.ok(updated.updatedAt >= job.updatedAt);
			// immutable identity fields survive a patch
			assert.equal(updated.toolCallId, "call-store");
			assert.equal(jobStore.getJob(updated.id)!.toolCallId, "call-store");

			const listed = jobStore.listJobs("chat_storetest");
			assert.ok(listed.some((j) => j.id === job.id));
			assert.equal(jobStore.listJobs("chat_other").some((j) => j.id === job.id), false, "jobs are scoped to their chat");

			const byTool = jobStore.findJobByToolCallId("chat_storetest", "call-store");
			assert.equal(byTool?.id, job.id);
			assert.equal(jobStore.findJobByToolCallId("chat_storetest", "call-missing"), null);
			jobStore.deleteJobsForChat("chat_storetest");
		});

		it("a read replaces the provider's words in an older job", async () => {
			const s = await open();
			const raw = "401 Unauthorized: The key abcd1234 is revoked";
			const job = s.jobStore.createJob({ kind: "pdf", chatId: "chat_oldjob", toolCallId: "call-old" });
			s.jobStore.updateJob(job.id, { status: "error", error: `the reader crashed — ${raw}`, result: { brief: `PDF failed: the reader crashed — ${raw}` } });
			await s.reopen();
			for (const read of [s.jobStore.getJob(job.id), s.jobStore.listJobs("chat_oldjob")]) {
				const text = JSON.stringify(read);
				assert.equal(text.split("The provider refused your API key.").length, 3, "in the error and in the result");
				assert.ok(!text.includes("abcd1234"));
			}
			s.jobStore.deleteJobsForChat("chat_oldjob");
		});

		// ── push-architecture S4 (2026-10-02): every WRITE announces on the
		// events channel (notify-after-write); reads stay silent ──
		it("every mutation emits jobs-changed {chatId}; reads emit nothing", async () => {
			const { jobStore } = await open();
			const got: { chatId?: string }[] = [];
			const off = subscribe((e) => {
				if (e.type === "jobs-changed") got.push({ chatId: e.chatId });
			});
			const job = jobStore.createJob({ kind: "research", chatId: "chat_storeemit", toolCallId: "call-emit" });
			assert.deepEqual(got, [{ chatId: "chat_storeemit" }], "createJob announces after the write");
			got.length = 0;

			jobStore.updateJob(job.id, { activity: "still working" });
			assert.deepEqual(got, [{ chatId: "chat_storeemit" }], "updateJob announces on EVERY write — progress lines included");
			got.length = 0;

			jobStore.updateJob("job_missing", { activity: "noop" });
			assert.deepEqual(got, [], "a missing id wrote nothing — silent");

			jobStore.listJobs("chat_storeemit");
			jobStore.getJob(job.id);
			assert.deepEqual(got, [], "reads are silent");

			jobStore.deleteJobsForChat("chat_storeemit");
			assert.deepEqual(got, [{ chatId: "chat_storeemit" }], "a real delete announces");
			got.length = 0;
			jobStore.deleteJobsForChat("chat_storeemit");
			assert.deepEqual(got, [], "a zero-file delete wrote nothing — silent");
			off();
		});

		it("records are durable, ordered newest first, and fresh copies", async () => {
			const s = await open();
			const first = s.jobStore.createJob({ kind: "demo", chatId: "chat_durable", toolCallId: "c1", input: { topic: "x" }, activity: "queued" });
			const second = s.jobStore.createJob({ kind: "visual", chatId: "chat_durable", toolCallId: "c2" });
			s.jobStore.updateJob(first.id, { updatedAt: "2999-01-01T00:00:00.000Z", usage: { inputTokens: 3, calls: 1 } as never });
			await s.reopen();
			assert.deepEqual(s.jobStore.listJobs("chat_durable").map((j) => j.id), [first.id, second.id]);
			const stored = s.jobStore.getJob(first.id)!;
			assert.deepEqual(stored.input, { topic: "x" });
			assert.equal(stored.activity, "queued");
			stored.status = "error";
			assert.equal(s.jobStore.getJob(first.id)!.status, "running");
			assert.equal(s.jobStore.deleteJobsForChat("chat_durable"), 2);
			await s.reopen();
			assert.deepEqual(s.jobStore.listJobs("chat_durable"), []);
			assert.equal(s.jobStore.getJob(first.id), null);
		});
	});
}
