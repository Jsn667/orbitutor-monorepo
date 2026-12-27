/**
 * Plugin agent/task record stores (the `pluginRecordStores` member of
 * Stores), run against every adapter with the core-plugin layout
 * (`<core data>/<pluginId>/{agents,tasks}`). Task cases moved from
 * tests/plugin-task-records.test.ts; the fs-only cases (file modes, corrupt
 * files, symlinks, community package paths) stay there.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import type { PluginAgentRecord } from "@orbitutor/core/plugin-agents";
import type { PluginTaskRecord } from "@orbitutor/core/plugin-workers";
import type { ContractSession } from "./chat-job-plugin-harness.ts";

function record(extra: Partial<PluginTaskRecord> = {}): PluginTaskRecord {
	return { version: 1, id: "task_one", definitionId: "worker", requestId: "request_one", input: { source: "trusted" }, prompt: "Explicit instructions", model: { provider: "fixture", id: "offline" }, purpose: "background", maxTurns: 3,
		createdAt: "2026-10-31T00:00:00.000Z", updatedAt: "2026-10-31T00:00:00.000Z", status: "queued", turns: 0, messages: [{ role: "user", content: "Explicit instructions", timestamp: 1 }], ...extra };
}
const success = (result: unknown = false) => record({ status: "succeeded", result, completedAt: "2026-10-31T00:01:00.000Z" });
function agent(extra: Partial<PluginAgentRecord> = {}): PluginAgentRecord {
	return { version: 1, id: "agent_one", definitionId: "helper", status: "idle", messages: [], pending: [], acceptedInputs: [],
		createdAt: "2026-10-31T00:00:00.000Z", updatedAt: "2026-10-31T00:00:00.000Z", ...extra } as PluginAgentRecord;
}
const tasks = (s: ContractSession, pluginId = "fixture-core") => s.pluginRecordStores.createPluginTaskRecordStore(path.join(s.pluginDataDirectory(pluginId), "tasks"));
const agents = (s: ContractSession, pluginId = "fixture-core") => s.pluginRecordStores.createPluginAgentRecordStore(path.join(s.pluginDataDirectory(pluginId), "agents"));

export function pluginRecordCases(open: () => Promise<ContractSession>): void {
	describe("plugin task records", () => {
		it("missing reads are empty; saves round-trip as independent copies, per plugin", async () => {
			const s = await open();
			assert.equal(tasks(s).get("missing"), null);
			assert.deepEqual(tasks(s).list(), []);
			const value = success({ final: 0 });
			tasks(s).save(value);
			await s.reopen();
			assert.deepEqual(tasks(s).get(value.id), value);
			assert.deepEqual(tasks(s).list(), [value]);
			(tasks(s).get(value.id)!.result as { final: number }).final = 999;
			assert.deepEqual(tasks(s).get(value.id)?.result, { final: 0 });
			assert.deepEqual(tasks(s, "other-core").list(), [], "records belong to their plugin");
		});

		it("unbounded tasks round-trip while legacy caps and max_turns outcomes remain unchanged", async () => {
			const s = await open();
			const unbounded = record(); delete unbounded.maxTurns;
			tasks(s).save(unbounded);
			const legacy = record({ id: "legacy", status: "failed", completedAt: "2026-10-31T00:01:00.000Z", turns: 3,
				error: { code: "max_turns", message: "Worker exhausted maxTurns without an accepted result" } });
			tasks(s).save(legacy);
			await s.reopen();
			assert.deepEqual(tasks(s).get(unbounded.id), unbounded);
			assert.equal(Object.hasOwn(tasks(s).get(unbounded.id)!, "maxTurns"), false);
			assert.deepEqual(tasks(s).get(legacy.id), legacy);
			assert.equal(tasks(s).list().length, 2);
			for (const maxTurns of [0, -1, 1.5, null, "3", Number.MAX_SAFE_INTEGER + 1]) {
				assert.throws(() => tasks(s).save({ ...unbounded, maxTurns } as never), /Corrupt|unsupported/);
			}
		});

		it("all falsy JSON results persist, while absent success and non-JSON data cannot be coerced", async () => {
			const s = await open();
			for (const value of [false, 0, "", null]) { tasks(s).save(success(value)); assert.equal(tasks(s).get("task_one")?.result, value); }
			for (const value of [undefined, Infinity, NaN, () => {}, BigInt(3), new Date()]) assert.throws(() => tasks(s).save({ ...success(), result: value }));
			await s.reopen();
			assert.equal(tasks(s).get("task_one")?.result, null);
		});

		it("invalid ids and invalid records are refused without changing the stored record", async () => {
			const s = await open();
			tasks(s).save(record());
			assert.throws(() => tasks(s).save(record({ turns: -1 })));
			for (const id of ["../escape", "with.dot", "", "a".repeat(129)]) {
				assert.throws(() => tasks(s).get(id), /Invalid/); assert.throws(() => tasks(s).save(record({ id })), /Invalid/);
			}
			await s.reopen();
			assert.deepEqual(tasks(s).get("task_one"), record());
		});

		it("a read replaces the provider's words in an older task and an older agent", async () => {
			const s = await open();
			const raw = "401: Incorrect API key provided: raw-key-1234";
			const messages = [{ role: "assistant", api: "x", provider: "x", model: "x", usage: {}, content: [], stopReason: "error", errorMessage: raw, timestamp: 1 }] as never;
			tasks(s).save(record({ status: "failed", completedAt: "2026-10-31T00:01:00.000Z", messages, error: { code: "run_error", message: raw } }));
			agents(s).save(agent({ status: "error", messages, error: raw } as never));
			await s.reopen();
			for (const read of [tasks(s).get("task_one"), tasks(s).list(), agents(s).get("agent_one"), agents(s).list()]) {
				assert.ok(read && JSON.stringify(read).includes("The provider refused your API key."));
				assert.ok(!JSON.stringify(read).includes("raw-key-1234"));
			}
		});

		it("list follows the fs file-name order", async () => {
			const s = await open();
			for (const id of ["b", "a", "a-b", "a_b"]) tasks(s).save(record({ id, requestId: id }));
			await s.reopen();
			// "a-b.json" < "a.json" < "a_b.json" < "b.json" ('-' < '.' < '_'), unlike the ids themselves.
			assert.deepEqual(tasks(s).list().map((r) => r.id), ["a-b", "a", "a_b", "b"]);
		});

		it("recovery reads by task or acceptance id without mutating", async () => {
			const s = await open();
			tasks(s).save(success(0));
			const read = (taskId?: string, requestId?: string, pluginId = "fixture-core") => s.pluginRecordStores.readPluginTaskRecord(s.pluginsRoot, pluginId, taskId, requestId, s.core);
			assert.deepEqual(read("task_one"), success(0));
			assert.deepEqual(read(undefined, "request_one"), success(0));
			assert.deepEqual(read("task_one", "request_one"), success(0));
			assert.throws(() => read("task_one", "different"), /mismatch/);
			assert.equal(read("missing"), null);
			assert.equal(read(undefined, "missing"), null);
			assert.equal(read("task_one", undefined, "other-core"), null);
			for (const plugin of ["../escape", "MixedCase", "with.dot", ""]) assert.throws(() => read("task_one", undefined, plugin), /plugin id/);
			assert.throws(() => read("../escape"), /task id/);
			assert.throws(() => read(undefined, ""), /request id/);
			assert.throws(() => read(), /required/);
			tasks(s).save(record({ id: "duplicate" }));
			assert.throws(() => read(undefined, "request_one"), /Duplicate/);
		});

		it("opaque Unicode/punctuation request ids are lookup keys only", async () => {
			const s = await open();
			const requestId = '../学習:chunk:["1",2]';
			tasks(s).save({ ...success(), requestId });
			await s.reopen();
			assert.equal(s.pluginRecordStores.readPluginTaskRecord(s.pluginsRoot, "fixture-core", undefined, requestId, s.core)?.id, "task_one");
		});

		it("bootstrap recovery interrupts unfinished records durably, preserves successes and is idempotent", async () => {
			const s = await open();
			tasks(s).save(record());
			tasks(s).save(record({ id: "running", requestId: "running", status: "running" }));
			tasks(s).save({ ...success(0), id: "success", requestId: "success" });
			tasks(s, "other-core").save(record({ id: "dup_a", requestId: "same" }));
			tasks(s, "other-core").save(record({ id: "dup_b", requestId: "same" }));
			const errors = s.pluginRecordStores.recoverPluginTaskRecords(s.pluginsRoot, s.core);
			assert.deepEqual(Object.keys(errors), ["other-core"]);
			assert.match(errors["other-core"]!, /Duplicate/);
			await s.reopen();
			assert.equal(tasks(s).get("task_one")?.status, "interrupted");
			assert.equal(tasks(s).get("task_one")?.error?.code, "interrupted");
			assert.equal(tasks(s).get("running")?.status, "interrupted");
			assert.deepEqual(tasks(s).get("success"), { ...success(0), id: "success", requestId: "success" });
			assert.equal(tasks(s, "other-core").get("dup_a")?.status, "queued", "a failing package is left untouched");
			const interrupted = tasks(s).get("task_one");
			s.pluginRecordStores.recoverPluginTaskRecords(s.pluginsRoot, s.core);
			assert.deepEqual(tasks(s).get("task_one"), interrupted);
		});
	});

	describe("plugin agent records", () => {
		it("save → get → list round-trips per plugin as fresh copies", async () => {
			const s = await open();
			assert.equal(agents(s).get("agent_one"), null);
			agents(s).save(agent());
			agents(s).save(agent({ id: "agent-0", status: "waiting" }));
			await s.reopen();
			assert.deepEqual(agents(s).get("agent_one"), agent());
			assert.deepEqual(agents(s).list().map((r) => r.id), ["agent-0", "agent_one"]);
			agents(s).get("agent_one")!.status = "error";
			assert.equal(agents(s).get("agent_one")!.status, "idle");
			assert.deepEqual(agents(s, "other-core").list(), []);
		});

		it("invalid ids and records throw before anything is stored", async () => {
			const s = await open();
			agents(s).save(agent());
			assert.throws(() => agents(s).save(agent({ status: "bogus" as never })), /Invalid plugin agent record/);
			assert.throws(() => agents(s).save(agent({ definitionId: "../x" })), /Invalid/);
			for (const id of ["../escape", "", "a/b", "a.b", "x".repeat(129)]) {
				assert.throws(() => agents(s).get(id), /Invalid/);
				assert.throws(() => agents(s).save(agent({ id })), /Invalid/);
			}
			await s.reopen();
			assert.deepEqual(agents(s).list(), [agent()]);
		});
	});
}
