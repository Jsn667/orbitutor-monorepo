import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test, type TestContext } from "node:test";
import { Type } from "typebox";
import type { PluginBackendContext } from "@orbitutor/core/plugins";
import { createPluginHost } from "../src/server/plugin-host.ts";
import { pluginProblemTools } from "../src/agent/plugin-problem-tools.ts";
import { createPracticeGate, problemTool, concludeTool } from "../src/agent/tools/practice.ts";
import { activeProblemOf, type LhMessage } from "@orbitutor/core/native-messages";

async function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-problems-")), directory = path.join(root, "plugins"), dist = path.join(directory, "example", "dist");
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify({ apiVersion: 1, id: "example", name: "Example", version: "1.0.0", minAppVersion: "0.4.0", backend: "backend.cjs" }));
  fs.writeFileSync(path.join(dist, "backend.cjs"), "exports.activate = ctx => { ctx.handle('context', () => ctx); };");
  const host = createPluginHost({ directory, appVersion: "0.4.1", createServices: () => ({ learning: {}, inference: {}, agents: { dispose: async () => {} }, workers: { dispose: async () => {} }, createBackgroundTool() { throw Error("Unexpected background tool"); } }) as never });
  t.after(async () => { await host.dispose(); fs.rmSync(root, { recursive: true, force: true }); });
  await host.initialize(); await host.setEnabled("example", true);
  return { host, ctx: await host.call("example", "context") as PluginBackendContext };
}
const definition = () => ({ id: "code", label: "Coding problem", contractVersion: 1, tool: { toolName: "code_problem", description: "Pose code" }, problemSchema: Type.Object({ starter: Type.String() }), submissionSchema: Type.String() });
const input = { statement: "Implement f", mode: "composition", modelSolution: "return 1", payload: { starter: "function f() {}" } };

test("practice-only registrations preserve package atomicity and reject builtin collisions", async t => {
  const { host, ctx } = await fixture(t);
  const off = ctx.registerProblemType({ ...definition(), tool: { toolName: "problem", description: "Collision" } });
  ctx.registerInstructions({ agents: ["practice"], text: "Do not leak a rejected package" });
  assert.deepEqual(host.agentContributions({ chatId: "chat", agent: "practice" }, ["problem", "conclude"]), { instructions: [], tools: [] });
  assert.match(host.list()[0]!.error!, /collision/); off(); ctx.registerProblemType(definition());
  const contributions = host.agentContributions({ chatId: "chat", agent: "practice" }, ["problem", "conclude"]);
  assert.equal(contributions.problemTypes?.length, 1); assert.equal(host.list()[0]!.error, undefined);
  for (const agent of ["prober", "teacher"] as const) assert.equal(host.agentContributions({ chatId: "chat", agent }, []).problemTypes, undefined);
});

test("unregister aborts exact registration ownership without reviving captured callbacks", async t => {
  const { host, ctx } = await fixture(t), off = ctx.registerProblemType(definition());
  const captured = host.resolveProblemType("example", "code", 1);
  assert.equal(captured.status, "available"); if (captured.status !== "available") return;
  off(); assert.equal(captured.signal.aborted, true); assert.throws(() => captured.requireActive());
  ctx.registerProblemType(definition()); off();
  assert.equal(host.resolveProblemType("example", "code", 1).status, "available");
  assert.throws(() => captured.requireActive());
  assert.equal(host.resolveProblemType("example", "code", 2).status, "unavailable");
  await host.setEnabled("example", false);
  assert.equal(host.resolveProblemType("example", "code", 1).status, "unavailable");
});

test("native and plugin poses atomically share one gate and the existing conclude tool", async t => {
  const { host, ctx } = await fixture(t); ctx.registerProblemType(definition());
  const contributions = host.agentContributions({ chatId: "chat", agent: "practice" }, []), gate = { problemActive: false };
  const plugin = pluginProblemTools(contributions.problemTypes!, "chat", gate)[0]!;
  const result = await plugin.execute("code-call", input);
  assert.equal(gate.problemActive, true); assert.equal((result as { terminate?: boolean }).terminate, true);
  const native = problemTool(gate);
  const refused = await native.execute("native-call", { statement: "Native", mode: "recall", modelSolution: "x" });
  assert.equal(refused.isError, true);
  const messages = [{ id: "pose", role: "assistant", content: [{ type: "toolCall", id: "code-call", name: "code_problem", arguments: input }] },
    { id: "ack", role: "toolResult", toolCallId: "code-call", toolName: "code_problem", ...result }] as unknown as LhMessage[];
  assert.equal(activeProblemOf(messages)?.pluginProblem?.typeId, "code");
  const ended = await concludeTool(gate).execute("end", { outcome: "solved", verdict: "Done", rung: null, missClass: null, retest: false });
  assert.deepEqual(ended.details, { problemCallId: "code-call" });
  assert.equal(gate.problemActive, false);
  assert.equal((await native.execute("native-call", { statement: "Native", mode: "recall", modelSolution: "x" })).isError, undefined);
});

test("bad plugin authoring or graph targets never claim the shared problem gate", async t => {
  const { host, ctx } = await fixture(t); ctx.registerProblemType(definition());
  const gate = { problemActive: false }, contributions = host.agentContributions({ chatId: "chat", agent: "practice" }, []);
  const tool = pluginProblemTools(contributions.problemTypes!, "chat", gate, () => [{ id: "n", name: "Node" }])[0]!;
  assert.equal((await tool.execute("bad", { ...input, payload: { starter: 2 } })).isError, true); assert.equal(gate.problemActive, false);
  assert.equal((await tool.execute("bad-target", { ...input, target: ["absent"] })).isError, true); assert.equal(gate.problemActive, false);
  const prepared = tool.prepareArguments!({ ...input, target: ["Node"] });
  assert.deepEqual((prepared as { target: string[] }).target, ["n"]);
});

test("a plugin problem obeys the problem limit of a warm-up and counts toward it (slice L5)", async t => {
  const { host, ctx } = await fixture(t); ctx.registerProblemType(definition());
  const contributions = host.agentContributions({ chatId: "chat", agent: "practice" }, []);
  const native = { statement: "Native", mode: "recall", modelSolution: "x" } as const;
  const conclude = { outcome: "solved", verdict: "Good.", rung: null, missClass: null, retest: false } as const;
  const messages: LhMessage[] = [];
  // Each turn builds its gate from the record, as the practice agent does.
  const newTurn = () => {
    const gate = createPracticeGate({ chatId: "chat", chatStore: { getChat: () => ({ messages, kind: "practice", practiceSource: { lessonChatId: "lesson", stepIds: ["a"], maxProblems: 2 } }) } });
    return { gate, plugin: pluginProblemTools(contributions.problemTypes!, "chat", gate)[0]! };
  };
  const save = (id: string, name: string, args: unknown, result: object) => messages.push(...[
    { id: `a-${id}`, role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] },
    { id: `r-${id}`, role: "toolResult", toolCallId: id, toolName: name, isError: false, ...result }] as unknown as LhMessage[]);

  const first = newTurn();
  const posed = await first.plugin.execute("p1", input);
  assert.equal((posed as { isError?: boolean }).isError, undefined);
  save("p1", "code_problem", input, posed);
  save("c1", "conclude", conclude, await concludeTool(first.gate).execute("c1", conclude as never));

  // The stored plugin problem counts: one more problem is left.
  const second = newTurn();
  assert.equal((await problemTool(second.gate).execute("p2", native as never)).isError, undefined);
  await concludeTool(second.gate).execute("c2", conclude as never);
  const refused = await second.plugin.execute("p3", input) as { isError?: boolean; details: { problems?: string[]; pluginProblem?: unknown } };
  assert.equal(refused.isError, true);
  assert.match(refused.details.problems![0]!, /limit of 2/);
  assert.equal(refused.details.pluginProblem, undefined);
  assert.equal(second.gate.problemActive, false);
});
