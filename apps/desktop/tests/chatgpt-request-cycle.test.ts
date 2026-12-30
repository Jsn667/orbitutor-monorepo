import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { type Model } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import { piModels, piEngineForSpec, appIdentity } from "@orbitutor/server/agent/models.ts";
import { refreshChatGPTModels, chatGPTScopeCurrent } from "../src/agent/chatgpt-bridge.ts";
import { ChatGPTRequestCycle } from "../src/agent/chatgpt-request-cycle.ts";
import { createTeacherAgent } from "@orbitutor/server/agent/teacher-agent.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chatgpt-native-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
// The desktop boot installs the subscription connections (after LH_DATA_DIR is set).
const { bootDesktop } = await import("../src/server/boot.ts");
bootDesktop();
const { runPiTurn } = await import("@orbitutor/server/server/pi/ui-stream.ts");
const { projectedContextTokens } = await import("@orbitutor/server/server/compaction.ts");
import { endsInFailedTurn } from "@orbitutor/core/input-events";
import { newUserMessage, newNextMessage, newThinkingMessage, newAnswerResult, reconstructRequestCause, concludedByDismissalPair, type LhMessage } from "@orbitutor/core/native-messages";

const originalSend = Object.getOwnPropertyDescriptor(process, "send");
const originalConnected = Object.getOwnPropertyDescriptor(process, "connected");
const realFetch = globalThis.fetch;
const desktopMarker = process.env.LH_DESKTOP_SERVER, desktopSecret = process.env.LH_DESKTOP_API_SECRET, desktopIPC = process.env.LH_DESKTOP_IPC;
const model = piModels().getModel("openai", "gpt-5") as Model<"openai-responses">;
let epoch = 1, revision = 1, background = true;
let cut: "lease" | "payload" | "full" | "afterFetch" | "none" = "none";
let leases: boolean[] = [], fetches = 0, toolFirst = false;
let onLease: (count: number) => void = () => {}, leaseFails = false, toolCalls = 1;
let firstCall = { name: "again", arguments: "{}" };
const status = () => ({ available: true, pending: false, allowBackgroundUse: background, activeId: "scratch", accounts: [{ id: "scratch", registration: "oaiapp_scratch", email: "dummy@example.invalid", connected: true, planEnabled: true, background: !background }], error: null });
const ipc = (m: unknown) => (process.emit as (name: string, m: unknown) => boolean)("message", m);
function revoke(full = false) {
 background = false; if (full) epoch++;
 ipc({ channel: "lh:chatgpt", kind: "state", stamp: { epoch, authorityRevision: epoch, revision: ++revision }, status: status(), invalidate: full ? "all" : "background" });
}
before(() => {
 process.env.LH_DESKTOP_SERVER = "1"; process.env.LH_DESKTOP_API_SECRET = "d".repeat(64); process.env.LH_DESKTOP_IPC = "1";
 Object.defineProperty(process, "connected", { configurable: true, value: true });
 Object.defineProperty(process, "send", { configurable: true, value: (m: any, callback?: () => void) => {
  if (m.op === "lease") {
   leases.push(m.background); onLease(leases.length);
   assert.equal(m.expectedAccountId, "scratch"); assert.equal(m.expectedAuthorityRevision, epoch); assert.equal(m.selectedModelId, model.id);
   if (m.background && (cut === "lease" || cut === "full")) { const full = cut === "full"; cut = "none"; revoke(full); }
  }
  const value = { epoch, authorityRevision: epoch, revision, ...(m.op === "lease" ? { accountId: "scratch", accessToken: "dummy-oauth-native" } : { status: status(), accountId: "scratch", models: [{ id: model.id, name: "Scratch" }] }) };
  const refused = m.op === "lease" && (leaseFails || (m.background && !background));
  queueMicrotask(() => ipc({ channel: "lh:chatgpt", id: m.id, op: m.op, ...(refused ? { ok: false, error: `RAW PROVIDER TEXT ${m.background && !background ? "background" : "invalid_grant"}` } : { ok: true, value }) })); callback?.(); return true;
 } });
 globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  assert.equal(request.url, "https://api.openai.com/v1/responses");
  assert.equal(request.headers.get("authorization"), "Bearer dummy-oauth-native");
  assert.equal(request.headers.get("user-agent"), appIdentity().userAgent.custom);
  const sent = await request.text(); assert(!sent.includes("madeOn"));
  const body = JSON.parse(sent); assert.equal(body.model, model.id); assert.equal(body.store, false);
  fetches++;
  if (cut === "afterFetch") { cut = "none"; revoke(); throw new Error("admitted local abort"); }
  if (toolFirst && fetches <= toolCalls) {
   const call = { type: "function_call", id: "fc_again", call_id: "call_again", ...firstCall, namespace: "learnharness", status: "completed" };
   return new Response([{ type: "response.output_item.added", output_index: 0, item: call }, { type: "response.output_item.done", output_index: 0, item: call }, { type: "response.completed", response: { status: "completed", output: [call], usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 } } }].map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }
  const item = { id: "msg_native", type: "message", role: "assistant", content: [{ type: "output_text", text: "Accepted learner", annotations: [] }] };
  const events = [{ type: "response.created", response: { id: "resp_native" } }, { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } }, { type: "response.content_part.added", output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } }, { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "Accepted learner" }, { type: "response.output_item.done", output_index: 0, item }, { type: "response.completed", response: { status: "completed", output: [item], usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 } } }];
  return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
 };
});
after(() => {
 if (desktopMarker === undefined) delete process.env.LH_DESKTOP_SERVER; else process.env.LH_DESKTOP_SERVER = desktopMarker;
 if (desktopIPC === undefined) delete process.env.LH_DESKTOP_IPC; else process.env.LH_DESKTOP_IPC = desktopIPC;
 if (desktopSecret === undefined) delete process.env.LH_DESKTOP_API_SECRET; else process.env.LH_DESKTOP_API_SECRET = desktopSecret;
 globalThis.fetch = realFetch;
 fs.rmSync(scratch, { recursive: true, force: true });
 if (originalSend) Object.defineProperty(process, "send", originalSend); else delete process.send;
 if (originalConnected) Object.defineProperty(process, "connected", originalConnected); else delete (process as { connected?: boolean }).connected;
});
const automatic = (id = "auto") => ({ id, role: "custom" as const, customType: "subagent-steer" as const, content: "Automatic result", details: { jobId: "dummy-job" }, display: true, timestamp: 2 });
async function nativeRun(where: typeof cut, staged: boolean, withLearner = true, commitThrows = false, lateAutomatic = false, withTool = false, localBudget?: "first" | "internal" | "combined-first" | "combined-internal") {
 epoch++; revision++; background = true; cut = where; leases = []; fetches = 0; toolFirst = withTool;
 await refreshChatGPTModels([model]);
 const combined = localBudget?.startsWith("combined-");
 const seed = newUserMessage("Initial learner"); const marker = automatic();
 // The mark of a phone message (ADR 0005, slice S8) must not go to ChatGPT.
 const learner: LhMessage = { ...newUserMessage(combined ? "L".repeat(2600) : "New learner"), id: "learner-late", madeOn: "phone" };
 const reference = { id: "side-combined", role: "custom", customType: "side-question", content: "S".repeat(2600), details: {}, display: false, timestamp: 2 } as AgentMessage;
 const messages = staged ? [seed, marker] : [seed];
 const purpose = { background: staged };
 let restored = 0, committed = 0, usage = 0, settled = 0, executed = 0, handedLate = false;
 let final: AgentMessage[] = [];
 let resolve!: () => void; const finished = new Promise<void>((done) => { resolve = done; });
 const cycle = new ChatGPTRequestCycle({ initialMessages: messages, staged: staged ? [marker] : undefined, foregroundOwed: !staged, purpose, scopeCurrent: chatGPTScopeCurrent,
  commitStaged: () => { if (commitThrows) throw new Error("scratch durable write failure"); committed++; },
  restoreAutomatic: (ids, retained) => { restored++; assert(ids.has(marker.id)); assert(!retained.has(marker.id)); agent.clearSteeringQueue(); },
 });
 const raw = piEngineForSpec({ provider: "chatgpt", id: model.id }, () => purpose.background, cycle);
 const engine = { ...raw, streamFn: (m: any, context: any, opts: any) => raw.streamFn(m, context, { ...opts, onPayload: async (payload: unknown) => { if (lateAutomatic && !handedLate) { handedLate = true; agent.steer(marker); } if (cut === "payload") { cut = "none"; await Promise.resolve(); revoke(); } return payload; } }) };
 const agent = createTeacherAgent(undefined, {
  validateContext: (actual) => {
   if (localBudget === "first" || (localBudget === "internal" && executed > 0)) throw new Error("Side-chat context budget exceeded; Retry or select a larger model.");
   if (combined && actual.some((message) => (message as { id?: string }).id === "side-combined")) {
    const live = actual.filter((message) => (message as { role: string }).role !== "system") as LhMessage[];
    assert.ok(projectedContextTokens(live.filter((message) => message.id !== "side-combined"), 100) < 1000, "steer alone fits synthetic budget");
    assert.ok(projectedContextTokens(live.filter((message) => message.id !== learner.id), 100) < 1000, "side alone fits synthetic budget");
    assert.ok(projectedContextTokens(live, 100) > 1000, "actual combined request does not fit");
    cycle.rejectLocalRequest(new Set(["side-combined"]));
    throw new Error("Side-chat context budget exceeded; Retry or select a larger model.");
   }
  },
  ...(localBudget === "combined-internal" ? { contextUpdates: () => executed > 0 ? [reference] : [] } : {}),
  engine, messages, chatId: "scratch-native-session", tools: withTool ? { again: {
   name: "again", label: "again", description: "scratch", parameters: Type.Object({}), execute: async () => {
    executed++; if (localBudget === "combined-internal") agent.steer(learner);
    return { content: [{ type: "text" as const, text: "Done" }], details: {} };
   },
  } } : {}, callPurpose: purpose, requestCycle: cycle, onUsage: () => usage++,
 });
 if (!staged && !lateAutomatic) agent.steer(marker);
 if (withLearner) agent.steer(learner);
 const handle = runPiTurn({ agent, requestCycle: cycle, beforeCycle: () => { if (localBudget === "combined-first") agent.steer(reference); }, onFinish: (m) => { settled++; final = m; resolve(); } });
 const firstView = new Response(handle.subscribe()).text();
 await finished;
 const wire = await firstView; const replay = await new Response(handle.subscribe()).text();
 assert.equal(settled, 1);
 assert.equal(replay.includes('"id":"auto"'), wire.includes('"id":"auto"'));
 assert.equal(replay.split('"type":"agent_end"').length, 2);
 const events = wire.split("\n\n").filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)) as AgentEvent);
 assert.equal(events.filter((e) => e.type === "agent_end").length, 1);
 assert.equal(events.filter((e) => e.type === "agent_start").length, 1);
 return { cycle, agent, final, wire, events, restored, committed, usage, executed, leases: [...leases], fetches };
}
for (const where of ["lease", "payload"] as const) for (const staged of [false, true]) {
 test(`real native drain -> ${where} denial -> same Agent foreground recovery, staged=${staged}`, { timeout: 5000 }, async () => {
  const r = await nativeRun(where, staged);
  assert.equal(r.fetches, 1); assert.deepEqual(r.leases, [true, false]); assert.equal(r.usage, 1); assert.equal(r.restored, 1);
  assert(!r.wire.includes('"id":"auto"')); assert(!r.wire.includes('"stopReason":"error"'));
  assert.equal(r.final.filter((m) => (m as { id?: string }).id === "learner-late").length, 1);
  assert.equal(r.events.filter((e) => e.type === "message_end" && (e.message as { id?: string }).id === "learner-late").length, 1);
  assert.equal(r.events.filter((e) => e.type === "turn_start").length, 1);
  assert.equal(await r.cycle.admission, false);
 });
}
test("initial automatic denial without learner creates no usage/visible marker/durable prefix", async () => {
 const r = await nativeRun("lease", true, false); assert(!r.final.some((m) => m.role === "assistant"), "no failed reply"); assert.equal(r.fetches, 0); assert.equal(r.usage, 0); assert.equal(r.committed, 0); assert.equal(await r.cycle.admission, false); assert(!r.wire.includes('"id":"auto"'));
});
for (const staged of [true, false]) test(`full invalidation never internally retries under a new authority, staged=${staged}`, async () => {
 const r = await nativeRun("full", staged); assert.equal(r.fetches, 0); assert.equal(r.usage, 0); assert.deepEqual(r.leases, [true]);
 assert.equal(r.restored, 1); assert(!r.wire.includes('"id":"auto"')); assert(!r.final.some((m) => (m as { id?: string }).id === "auto"));
 assert.deepEqual(r.final.slice(-2).map((m) => m.role), ["user", "assistant"], "the learner's message keeps its stopped reply");
 assert.equal(r.events.filter((e) => e.type === "message_end" && e.message.role === "assistant" && e.message.stopReason === "error").length, 1, "the open page gets the same reply");
});
test("successful staged prefix commits once before native dispatch and is visible exactly once", async () => {
 const r = await nativeRun("none", true, false); assert.equal(r.fetches, 1); assert.equal(r.committed, 1); assert.equal(await r.cycle.admission, true);
 assert.equal(r.events.filter((e) => e.type === "message_end" && (e.message as { id?: string }).id === "auto").length, 1);
});
test("durable staged input failure prevents dispatch and does not infer foreground replay", async () => {
 const r = await nativeRun("none", true, false, true); assert.equal(r.fetches, 0); assert.equal(r.usage, 0); assert.equal(await r.cycle.admission, false);
});
test("invalidation after fetch commitment cannot replay an admitted request", async () => {
 const r = await nativeRun("afterFetch", false); assert.equal(r.fetches, 1); assert.equal(r.restored, 0); assert.deepEqual(r.leases, [true]); assert.equal(await r.cycle.admission, true);
});

test("automatic arrival after completed foreground prose cannot manufacture another foreground request", async () => {
 const r = await nativeRun("lease", false, false, false, true);
 assert.equal(r.fetches, 1); assert.equal(r.usage, 1); assert.equal(r.restored, 1); assert.deepEqual(r.leases, [false, true]);
 assert.deepEqual(r.final.filter((m) => m.role === "assistant").map((m) => m.stopReason), ["stop"], "a complete reply gets no failed one after it");
 assert(!r.wire.includes('"id":"auto"'));
});
test("unfinished foreground ordinary-tool chain recovers without rerunning the completed tool", async () => {
 const r = await nativeRun("lease", false, false, false, true, true);
 assert.equal(r.fetches, 2); assert.equal(r.executed, 1); assert.equal(r.usage, 2); assert.deepEqual(r.leases, [false, true, false]);
 assert.equal(r.final.filter((m) => m.role === "toolResult").length, 1);
 assert(!r.wire.includes('"id":"auto"'));
});

test("local first-call context refusal restores unadmitted automatic input and retains an actionable SDK error without a lease or retry", async () => {
 const r = await nativeRun("none", true, true, false, false, false, "first");
 assert.equal(r.fetches, 0); assert.deepEqual(r.leases, []); assert.equal(r.usage, 0); assert.equal(r.committed, 0); assert.equal(r.restored, 1);
 assert.equal(await r.cycle.admission, false); assert(!r.wire.includes('"id":"auto"')); assert.match(r.wire, /Side-chat context budget exceeded/);
 assert.equal(r.final.filter((m) => m.role === "assistant" && m.stopReason === "error").length, 1);
 assert.equal(r.final.filter((m) => (m as { id?: string }).id === "learner-late").length, 1);
});
test("local internal context refusal keeps completed tools and restores new automatic input without another lease or foreground recovery", async () => {
 const r = await nativeRun("none", false, false, false, true, true, "internal");
 assert.equal(r.fetches, 1); assert.equal(r.executed, 1); assert.deepEqual(r.leases, [false]); assert.equal(r.usage, 1); assert.equal(r.restored, 1);
 assert.equal(r.final.filter((m) => m.role === "toolResult").length, 1); assert.match(r.wire, /Side-chat context budget exceeded/);
 assert(!r.wire.includes('"id":"auto"'));
});

for (const phase of ["first", "internal"] as const) test(`actual ${phase}-cycle combined steering/reference refusal has no extra native lease, dispatch or recovery`, async () => {
 const first = phase === "first";
 const r = await nativeRun("none", first, first, false, !first, !first, first ? "combined-first" : "combined-internal");
 assert.equal(r.fetches, first ? 0 : 1); assert.deepEqual(r.leases, first ? [] : [false]);
 assert.equal(r.executed, first ? 0 : 1); assert.equal(r.usage, first ? 0 : 1); assert.equal(r.restored, 1);
 assert.equal(r.final.filter((m) => (m as { id?: string }).id === "learner-late").length, 1);
 assert.equal(r.final.filter((m) => m.role === "toolResult").length, first ? 0 : 1);
 assert.equal(r.final.filter((m) => (m as { id?: string }).id === "side-combined").length, 0);
 assert(!r.wire.includes('"id":"auto"')); assert(!r.wire.includes('"id":"side-combined"'));
 assert.match(r.wire, /Side-chat context budget exceeded/);
 assert.equal(r.final.filter((m) => m.role === "assistant" && m.stopReason === "error").length, 1);
});

for (const admission of ["accepted", "denied"] as const) test(`handler publishes side delivery only after native admission: ${admission}`, async () => {
 epoch++; revision++; background = true; cut = admission === "denied" ? "lease" : "none"; leases = []; fetches = 0; toolFirst = false;
 await refreshChatGPTModels([model]);
 const { chatStore } = await import("@orbitutor/server/store/chats.ts");
 const { handleChatInput } = await import("@orbitutor/server/server/chat-handler.ts");
 const { runningTurn } = await import("@orbitutor/server/server/turn-runs.ts");
 const { sideConversationEntries } = await import("@orbitutor/core/side-chat");
 const chat = chatStore.createChat(`Native side admission ${admission}`);
 chatStore.saveSettings(chat.id, { model: { provider: "chatgpt", id: model.id } });
 const previous = { role: "assistant", id: "previous_teacher", api: "openai-responses", provider: "chatgpt", model: model.id,
  content: [{ type: "text", text: "An earlier completed explanation." }], stopReason: "stop", timestamp: 1,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
 } as LhMessage;
 const original = [newUserMessage("Initial learner"), previous]; chatStore.saveMessages(chat.id, original);
 const threads = [{ id: "side_native", anchor: { messageId: previous.id, partId: `${previous.id}-t0`, blockIndex: 0, blockText: "An earlier completed explanation." },
  open: true, createdAt: "2026-11-07T00:00:00Z", messages: [
   { id: "native_q", role: "user" as const, text: "RAW NATIVE QUESTION", at: "2026-11-07T00:00:00Z" },
   { id: "native_a", role: "assistant" as const, text: "RAW NATIVE REPLY", at: "2026-11-07T00:00:00Z" },
  ],
 }];
 chatStore.updateSideChats(chat.id, () => threads);
 const input = admission === "denied" ? { type: "steers", steers: [automatic("handler-auto")] } : { type: "text", text: "Continue the lesson" };
 const response = await handleChatInput(chat.id, input as Parameters<typeof handleChatInput>[1], (opts) => {
  assert.equal(chatStore.getChat(chat.id)!.messages.filter((m) => m.role === "custom" && m.customType === "side-question").length, 0);
  return createTeacherAgent(undefined, { ...opts, tools: {} });
 }, { snapshot: () => threads });
 const turn = runningTurn(chat.id); if (turn) await new Response(turn.subscribe()).text();
 assert.equal(response.status, admission === "denied" ? 403 : 200);
 assert.equal(fetches, admission === "denied" ? 0 : 1); assert.deepEqual(leases, [admission === "denied"]);
 const saved = chatStore.getChat(chat.id)!;
 assert.deepEqual(saved.messages.slice(0, original.length), original); assert.deepEqual(saved.sideChats, threads);
 assert.equal(saved.messages.filter((m) => m.role === "custom" && m.customType === "side-question").length, admission === "denied" ? 0 : 2);
 assert.equal(sideConversationEntries(saved).length, admission === "denied" ? 2 : 0, "unadmitted references must stay deliverable");
});

test("full native record reconstruction preserves original causes and reports genuine ambiguity", () => {
 const user = newUserMessage("Learner"); const auto = automatic();
 const assistant = { role: "assistant", id: "assistant", api: "openai-responses", provider: "chatgpt", model: model.id, content: [{ type: "toolCall", id: "call", name: "read", arguments: {} }], stopReason: "toolUse", timestamp: 3, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } as LhMessage;
 const result = { role: "toolResult", id: "result", toolName: "read", toolCallId: "call", content: [], details: {}, isError: false, timestamp: 4 } as LhMessage;
 for (const [origin, expected] of [[user, "foreground"], [auto, "background"]] as const) assert.equal(reconstructRequestCause(JSON.parse(JSON.stringify([origin, assistant, result]))), expected);
 assert.equal(reconstructRequestCause([auto, user, assistant, result]), "ambiguous");
 assert.equal(reconstructRequestCause([user, auto, assistant, result]), "background");
 assert.equal(reconstructRequestCause([assistant, result]), "ambiguous");
 assert.equal(reconstructRequestCause([auto, newThinkingMessage("problem", "working")]), "ambiguous");
 assert.equal(reconstructRequestCause([auto, assistant, newNextMessage()]), "foreground");
 assert.equal(reconstructRequestCause([user, ...concludedByDismissalPair("problem")]), "foreground");
 const question = { ...assistant, content: [{ type: "toolCall", id: "question", name: "quiz", arguments: {} }] } as LhMessage;
 assert.equal(reconstructRequestCause([auto, question, newAnswerResult("question", "quiz", { kind: "quiz", questionText: "Scratch", dontKnow: false, answers: [], answeredAt: "2026-10-24T00:00:00Z" })]), "foreground");
 assert.equal(reconstructRequestCause([auto, question, { ...newAnswerResult("question", "quiz", {}), details: null }]), "background");
 assert.equal(reconstructRequestCause([auto, question, newAnswerResult("orphan", "quiz", {})]), "ambiguous");
 assert.equal(reconstructRequestCause([user, { ...user, content: "conflict" }]), "ambiguous");
});

/** One lesson with an open page: the real handler, routes, turn and `SessionModel`. */
async function openLesson(messages: LhMessage[]) {
 epoch++; revision++; background = true; cut = "none"; leases = []; fetches = 0; toolFirst = false; toolCalls = 1; leaseFails = false; onLease = () => {};
 await refreshChatGPTModels([model]);
 const { chatStore } = await import("@orbitutor/server/store/chats.ts");
 const { jobStore } = await import("@orbitutor/server/store/jobs.ts");
 const { buildProbeHandoffSteer, buildSubagentSteer } = await import("@orbitutor/core/contracts");
 const { handleChatInput, handleChatRequest } = await import("@orbitutor/server/server/chat-handler.ts");
 const { deliverJobResult, discardChatDeliveries, steerLiveChat } = await import("@orbitutor/server/server/jobs.ts");
 const { abortTurn, clearTurnFailure } = await import("@orbitutor/server/server/turn-runs.ts");
 const { isTurnRunning } = await import("@orbitutor/server/server/turn-liveness.ts");
 const { GET: readChat } = await import("@orbitutor/server/routes/chats/[id].ts");
 const { GET: readStream } = await import("@orbitutor/server/routes/chats/[id]/stream.ts");
 const { SessionModel } = await import("@orbitutor/core/session-core");
 const { id } = chatStore.createChat("Tides");
 chatStore.saveSettings(id, { model: { provider: "chatgpt", id: model.id } }); chatStore.saveMessages(id, messages);
 const saved = () => chatStore.getChat(id)!.messages;
 const posts: string[] = [];
 const open = () => new SessionModel({ chatId: id, initialMessages: saved(), fetch: (async (url: string, init?: RequestInit) => {
  const request = new Request(`http://127.0.0.1${url}`, init);
  if (init?.method === "POST") { posts.push(JSON.parse(String(init.body)).input.type); return handleChatRequest(request); }
  return (url.includes("/stream") ? readStream : readChat)(request, { params: Promise.resolve({ id }) });
 }) as typeof fetch });
 const settled = async () => { for (let i = 0; i < 400 && isTurnRunning(id); i++) await new Promise((done) => setTimeout(done, 5)); assert(!isTurnRunning(id)); };
 /** What the page does after each turn: read the record, then continue if a reply is owed. */
 const synced = async (page: ReturnType<typeof open>) => {
  await settled();
  for (let i = 0; i < 3; i++) { const record = await page.readRecord(); if (record) await page.continueIfOwed(record.messages); await settled(); }
 };
 /** The same after a restart of the app, which forgets each error in memory. */
 const restarted = async () => { clearTurnFailure(id); const page = open(); await page.continueIfOwed(saved()); await synced(page); return page; };
 /** A job result or a handoff starts a turn without the page. */
 const startSteer = async (steer: LhMessage) => { const { status } = await handleChatInput(id, { type: "steers", steers: [steer] } as never); await settled(); return status; };
 /** The same through the real queue, which starts the turn when the lesson is idle. It gives the id of the message. */
 const deliver = async (kind: "a handoff" | "a job result") => {
  after(() => { discardChatDeliveries(id); jobStore.deleteJobsForChat(id); });
  const count = leases.length, result = { brief: "Dummy result", sources: [] };
  const steer = kind === "a handoff" ? buildProbeHandoffSteer(id) : buildSubagentSteer(jobStore.updateJob(jobStore.createJob({ kind: "research", chatId: id, toolCallId: "dummy-call" }).id, { status: "done", result, delivery: { kind: "result", status: "pending" } })!, result);
  void deliverJobResult(steer).catch(() => {});
  for (let i = 0; i < 1000 && leases.length === count; i++) await new Promise((done) => setTimeout(done, 5));
  await settled();
  return steer.id;
 };
 return { saved, posts, open, synced, restarted, startSteer, deliver, join: (message: LhMessage) => steerLiveChat(id, message), stop: () => abortTurn(id) };
}
const said = (id: string, content: unknown[], stopReason = "toolUse") => ({ role: "assistant", id, api: "openai-responses", provider: "chatgpt", model: model.id, content, stopReason, timestamp: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }) as unknown as LhMessage;
const probed = () => [newUserMessage("Teach me tides"), said("p", [{ type: "toolCall", id: "pd", name: "probe_done", arguments: { assessment: { strands: [] } } }]),
 { id: "pr", role: "toolResult", toolCallId: "pd", toolName: "probe_done", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 1 } as unknown as LhMessage, said("t", [{ type: "text", text: "Hello" }], "stop")];
const planEntry = { id: "pb", role: "custom", customType: "plan-block", content: "", display: true, details: { planCallId: "pl", block: { kind: "full", at: "2026-01-01T00:00:00.000Z", current: null, nodes: [], edges: [] } }, timestamp: 1 } as unknown as LhMessage;
const asked = said("q", [{ type: "toolCall", id: "q1", name: "quiz", arguments: { question: "Why?", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A", explanation: "x", type: "check", nodeId: "a" } }]);
const learnerAnswer = { kind: "quiz" as const, questionText: "Why?", dontKnow: false, answers: [{ label: "A", value: "A" }], answeredAt: "2026-12-01T00:00:00Z", correct: true };
const kindsOf = (messages: readonly LhMessage[]) => messages.map((m) => m.role === "custom" ? m.customType : m.role === "assistant" ? `assistant:${m.stopReason}` : m.role);

for (const withPlan of [false, true]) {
 const seed = () => [...probed(), asked, ...(withPlan ? [planEntry] : [])];
 const where = withPlan ? "with a plan block" : "with no plan block";
 test(`Stop before the request, ${where}: the record keeps the answer and the stopped reply, and nothing starts by itself`, { timeout: 20_000 }, async () => {
  const lesson = await openLesson(seed());
  const page = lesson.open();
  onLease = (count) => { if (count === 1) { page.stop(); lesson.stop(); } };
  await page.submitAnswer("quiz", "q1", learnerAnswer as never);
  await lesson.synced(page);
  assert.deepEqual([lesson.posts, fetches], [["answer"], 0]);
  assert.deepEqual(kindsOf(lesson.saved()).slice(-2), ["toolResult", "assistant:aborted"]);
  const again = await lesson.restarted();
  assert.deepEqual([lesson.posts, fetches], [["answer"], 0]);
  await again.send({ type: "text", text: "Go on" });
  await lesson.synced(again);
  assert.deepEqual([lesson.posts, fetches], [["answer", "text"], 1]);
  assert.equal(lesson.saved().filter((m) => m.role === "toolResult" && m.toolCallId === "q1").length, 1);
 });
 test(`a repeated sign-in error, ${where}: a clear message, no repeated posts, and Try again sends one request`, { timeout: 20_000 }, async () => {
  const lesson = await openLesson(seed());
  const page = lesson.open();
  leaseFails = true;
  await page.submitAnswer("quiz", "q1", learnerAnswer as never);
  await lesson.synced(page);
  assert.deepEqual([lesson.posts, fetches], [["answer"], 0]);
  const text = "Your ChatGPT session expired. Reconnect in Providers. No API-key fallback was used.";
  assert.equal(page.getState().error?.message, text);
  const again = await lesson.restarted();
  assert.equal(again.getState().error?.message, text);
  assert(endsInFailedTurn(lesson.saved()), "the page shows Try again");
  await again.send({ type: "retry" });
  await lesson.synced(again);
  assert.deepEqual([lesson.posts, fetches], [["answer", "retry"], 0]);
  assert(!JSON.stringify(lesson.saved()).includes("RAW PROVIDER TEXT"));
  leaseFails = false;
  await again.send({ type: "retry" });
  await lesson.synced(again);
  assert.deepEqual([lesson.posts, fetches], [["answer", "retry", "retry"], 1]);
  assert.equal(kindsOf(lesson.saved()).at(-1), "assistant:stop");
  assert.equal(lesson.saved().filter((m) => m.role === "toolResult" && m.toolCallId === "q1").length, 1);
 });
}
test("Stop after the plan, before the next request: nothing starts by itself", { timeout: 20_000 }, async () => {
 const lesson = await openLesson(probed());
 const page = lesson.open();
 toolFirst = true; firstCall = { name: "plan_init", arguments: JSON.stringify({ mermaid: "graph TD\n  a[Moon] --> b[Tides]" }) };
 onLease = (count) => { if (count === 2) { page.stop(); lesson.stop(); } };
 await page.send({ type: "text", text: "Make the plan" });
 await lesson.synced(page);
 assert.deepEqual(kindsOf(lesson.saved()).slice(-4), ["assistant:toolUse", "toolResult", "assistant:aborted", "plan-block"]);
 await lesson.restarted();
 assert.deepEqual([lesson.posts, fetches], [["text"], 1]);
});

const EXPIRED = "Your ChatGPT session expired. Reconnect in Providers. No API-key fallback was used.";
const BACKGROUND_OFF = "ChatGPT background use is off in this app. Enable Allow background use for all ChatGPT accounts in Providers to run this work. No API-key fallback was used.";
const CLOSED = "ChatGPT request cancelled or connection closed. No API-key fallback was used.";
type Lesson = Awaited<ReturnType<typeof openLesson>>;
type Page = ReturnType<Lesson["open"]>;
/** What ends the turn at the sign-in step of request `at`, and the message that the learner gets. */
const ENDS: Record<string, { end: (lesson: Lesson, page: Page) => void; text?: string }> = {
 "Stop": { end: (lesson, page) => { page.stop(); lesson.stop(); } },
 "a sign-in error": { end: () => { leaseFails = true; }, text: EXPIRED },
 "background use off": { end: () => revoke(), text: BACKGROUND_OFF },
};
const endsAt = (at: number, end: () => void) => { onLease = (count) => { if (count === at) end(); }; };
/** The turn left its reply. No reply starts by itself, and the next step of the learner sends one request. */
async function endedOnce(lesson: Lesson, page: Page, posts: string[], paid: number, text?: string) {
 await lesson.synced(page);
 assert.deepEqual([lesson.posts, fetches], [posts, paid]);
 assert.equal(kindsOf(lesson.saved()).at(-1), text ? "assistant:error" : "assistant:aborted");
 assert.equal(page.getState().error?.message, text);
 assert.equal(endsInFailedTurn(lesson.saved()), text !== undefined);
 assert(!JSON.stringify(lesson.saved()).includes("RAW PROVIDER TEXT"));
 onLease = () => {}; leaseFails = false; toolFirst = false;
 const again = await lesson.restarted();
 assert.deepEqual([lesson.posts, fetches], [posts, paid], "nothing starts after a restart");
 await again.send(text ? { type: "retry" } : { type: "text", text: "Go on" });
 await lesson.synced(again);
 assert.deepEqual([lesson.posts, fetches], [[...posts, text ? "retry" : "text"], paid + 1]);
 assert.equal(kindsOf(lesson.saved()).at(-1), "assistant:stop");
}
const summaryEntry = { id: "sum", role: "custom", customType: "compaction", content: "Summary", display: true, details: { at: "2026-01-01T00:00:00.000Z", firstKeptMessageId: "t", model: "m", tokensBefore: 1 }, timestamp: 3 } as unknown as LhMessage;
const toolDone = () => [said("r", [{ type: "toolCall", id: "rd", name: "list_sessions", arguments: {} }]), { id: "rr", role: "toolResult", toolCallId: "rd", toolName: "list_sessions", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 1 } as unknown as LhMessage];
const jobResult = () => automatic("job-1") as unknown as LhMessage;
const handoff = () => ({ ...jobResult(), id: "handoff-1", customType: "probe-handoff", details: {} }) as unknown as LhMessage;

for (const [name, { end, text }] of Object.entries(ENDS)) {
 for (const withSummary of [false, true]) test(`${name} in a background continue${withSummary ? ", with a summary at the end" : ""}: one post, and the reply stays`, { timeout: 20_000 }, async () => {
  const lesson = await openLesson([...probed(), jobResult(), ...toolDone(), ...(withSummary ? [summaryEntry] : [])]);
  const page = lesson.open();
  endsAt(1, () => end(lesson, page));
  await page.continueIfOwed(lesson.saved());
  assert.deepEqual(leases, [true], "it counts as background work");
  await endedOnce(lesson, page, ["continue"], 0, text);
 });
 for (const [kind, steer, seed] of [["a handoff", handoff, () => probed().slice(0, 3)], ["a job result", jobResult, probed]] as const) test(`${name} after ${kind} and a tool: the reply stays`, { timeout: 20_000 }, async () => {
  const lesson = await openLesson(seed());
  const page = lesson.open();
  toolFirst = true; firstCall = { name: "list_sessions", arguments: "{}" };
  endsAt(2, () => end(lesson, page));
  assert.equal(await lesson.startSteer(steer()), 200);
  await endedOnce(lesson, page, [], 1, text);
  assert.equal(lesson.saved().filter((m) => m.id === steer().id).length, 1);
 });
 test(`${name} in a learner's turn that a job result joined: the reply stays`, { timeout: 20_000 }, async () => {
  const lesson = await openLesson(probed());
  const page = lesson.open();
  toolFirst = true; toolCalls = 2; firstCall = { name: "list_sessions", arguments: "{}" };
  onLease = (count) => { if (count === 1) lesson.join(jobResult()); if (count === 3) end(lesson, page); };
  await page.send({ type: "text", text: "Go" });
  await lesson.synced(page);
  assert.deepEqual(leases.slice(0, 3), [false, true, true]);
  await endedOnce(lesson, page, ["text"], 2, text);
 });
 test(`${name} at the first request of a job result: no reply, and nothing of it in the record`, { timeout: 20_000 }, async () => {
  const lesson = await openLesson(probed());
  const page = lesson.open(), before = lesson.saved();
  endsAt(1, () => end(lesson, page));
  assert.equal(await lesson.startSteer(jobResult()), 403);
  await lesson.synced(page);
  assert.deepEqual([lesson.saved(), lesson.posts, fetches], [before, [], 0]);
 });
}
for (const name of ["a sign-in error", "background use off"]) test(`${name} at the first request of a handoff leaves no reply, also when the record owes one`, { timeout: 20_000 }, async () => {
 const lesson = await openLesson(probed().slice(0, 3));
 const before = lesson.saved();
 endsAt(1, () => ENDS[name]!.end(lesson, lesson.open()));
 assert.equal(await lesson.startSteer(handoff()), 403);
 assert.deepEqual(lesson.saved(), before);
});
test("background use that was off before a continue: one post and the clear message", { timeout: 20_000 }, async () => {
 const lesson = await openLesson([...probed(), jobResult(), ...toolDone()]);
 const page = lesson.open();
 revoke();
 await page.continueIfOwed(lesson.saved());
 await endedOnce(lesson, page, ["continue"], 0, BACKGROUND_OFF);
});
test("a changed account during the sign-in step: a message, and no request starts by itself under the new account", { timeout: 20_000 }, async () => {
 const lesson = await openLesson([...probed(), asked]);
 const page = lesson.open();
 endsAt(1, () => revoke(true));
 await page.submitAnswer("quiz", "q1", learnerAnswer as never);
 await endedOnce(lesson, page, ["answer"], 0, CLOSED);
});
for (const [kind, steer] of [["a handoff", handoff], ["a job result", jobResult]] as const) test(`Stop at the first request of ${kind}, when the record owes a reply: the stopped reply stays, and nothing starts by itself`, { timeout: 20_000 }, async () => {
 const lesson = await openLesson(probed().slice(0, 3));
 const page = lesson.open();
 endsAt(1, () => ENDS["Stop"]!.end(lesson, page));
 assert.equal(await lesson.startSteer(steer()), 403);
 await endedOnce(lesson, page, [], 0);
 assert(!lesson.saved().some((m) => m.id === steer().id), "the automatic message is not in the record");
});
for (const [kind, end] of [["a handoff", ["user", "assistant:stop", "probe-handoff", "assistant:stop"]], ["a job result", ["user", "subagent-steer", "assistant:stop"]]] as const) for (const owed of [true, false]) test(`Stop at the first request of ${kind} from the queue, when the record owes ${owed ? "a reply" : "nothing"}: only a new message starts a request, and the queue keeps ${kind}`, { timeout: 20_000 }, async () => {
 const lesson = await openLesson(owed ? probed().slice(0, 3) : probed());
 const page = lesson.open(), before = kindsOf(lesson.saved());
 endsAt(1, () => ENDS["Stop"]!.end(lesson, page));
 const steer = await lesson.deliver(kind);
 await lesson.synced(page);
 const stopped = [...before, ...(owed ? ["assistant:aborted"] : [])];
 assert.deepEqual([kindsOf(lesson.saved()), lesson.posts, fetches, leases.length], [stopped, [], 0, 1]);
 await page.send({ type: "text", text: "Go on" });
 for (let i = 0; i < 1000 && !lesson.saved().some((m) => m.id === steer); i++) await new Promise((done) => setTimeout(done, 5));
 await lesson.synced(page);
 // One request for the message. A job result goes with it. A handoff always starts its own turn after it.
 assert.deepEqual([kindsOf(lesson.saved()), lesson.posts, fetches], [[...stopped, ...end], ["text"], kind === "a handoff" ? 2 : 1]);
 assert.equal(lesson.saved().filter((m) => m.id === steer).length, 1);
});
