/** Copilot and Grok: a turn that ends before its request shows the message of its own provider.
 * The false desktop process gives dummy credentials, and no request reaches a network. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { NATIVE_SUBSCRIPTIONS } from "@orbitutor/core/contracts/subscriptions";
import { endsInFailedTurn } from "@orbitutor/core/input-events";
import { newUserMessage, type LhMessage } from "@orbitutor/core/native-messages";
import { piModels } from "@orbitutor/server/agent/models.ts";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-native-request-cycle-"));
process.env.LH_DATA_DIR = path.join(directory, "data"); process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
process.env.LH_DESKTOP_SERVER = "1"; process.env.LH_DESKTOP_API_SECRET = "d".repeat(64); process.env.LH_DESKTOP_IPC = "1";
const { bootDesktop } = await import("../src/server/boot.ts"); bootDesktop();
const { refreshSubscriptionModels } = await import("../src/agent/subscription-bridge.ts");
const { chatStore } = await import("@orbitutor/server/store/chats.ts");
const { handleChatRequest } = await import("@orbitutor/server/server/chat-handler.ts");
const { isTurnRunning } = await import("@orbitutor/server/server/turn-liveness.ts");
const { GET: readChat } = await import("@orbitutor/server/routes/chats/[id].ts");
const { GET: readStream } = await import("@orbitutor/server/routes/chats/[id]/stream.ts");
const { SessionModel } = await import("@orbitutor/core/session-core");

let background = true, epoch = 1, revision = 1, fetches = 0;
let onLease: () => string | undefined = () => undefined;
const leases: boolean[] = [];
const snapshot = () => ({
 statuses: NATIVE_SUBSCRIPTIONS.map((p) => ({ providerId: p.providerId, available: true, connected: true, pending: false, allowBackgroundUse: background, connectionId: `c-${epoch}`, epoch, authorityRevision: epoch, revision })),
 models: Object.fromEntries(NATIVE_SUBSCRIPTIONS.map((p) => [p.providerId, piModels().getModels(p.providerId)])),
});
const ipc = (m: unknown) => (process.emit as (name: string, m: unknown) => boolean)("message", m);
const connectionChanged = () => { revision++; ipc({ channel: "lh:subscriptions", op: "changed", snapshot: snapshot() }); };
const originalFetch = globalThis.fetch;
const connected = Object.getOwnPropertyDescriptor(process, "connected"), send = Object.getOwnPropertyDescriptor(process, "send");
before(() => {
 Object.defineProperty(process, "connected", { configurable: true, value: true });
 Object.defineProperty(process, "send", { configurable: true, value: (m: any, callback?: () => void) => {
  let error: string | undefined;
  if (m.op === "lease") { leases.push(m.background); error = onLease() ?? (m.background && !background ? "RAW PROVIDER TEXT background" : undefined); }
  queueMicrotask(() => ipc({ channel: m.channel, id: m.id, op: m.op, ...(error ? { ok: false, error } : { ok: true, value: m.op === "snapshot" ? snapshot() : { scope: m.scope, auth: { apiKey: "dummy" } } }) }));
  callback?.(); return true;
 } });
 globalThis.fetch = (async () => { fetches++; throw new Error("no network in this test"); }) as typeof fetch;
});
after(() => {
 globalThis.fetch = originalFetch;
 if (connected) Object.defineProperty(process, "connected", connected); else Reflect.deleteProperty(process, "connected");
 if (send) Object.defineProperty(process, "send", send); else Reflect.deleteProperty(process, "send");
 fs.rmSync(directory, { recursive: true, force: true });
});

/** A record that owes a reply after a job result: its `continue` counts as background work. */
function owedInBackground(provider: string, model: string): LhMessage[] {
 const said = (id: string, content: unknown[], stopReason: string) => ({ role: "assistant", id, api: "openai-responses", provider, model, content, stopReason, timestamp: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
 const call = (id: string, name: string, args: unknown) => [{ type: "toolCall", id, name, arguments: args }];
 const result = (id: string, toolCallId: string, toolName: string) => ({ id, role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: "ok" }], isError: false, timestamp: 1 });
 return [newUserMessage("Teach me tides"), said("p", call("pd", "probe_done", { assessment: { strands: [] } }), "toolUse"), result("pr", "pd", "probe_done"), said("t", [{ type: "text", text: "Hello" }], "stop"),
  { id: "job-1", role: "custom", customType: "subagent-steer", content: "Dummy result", details: { jobId: "job" }, display: true, timestamp: 2 }, said("r", call("rd", "list_sessions", {}), "toolUse"), result("rr", "rd", "list_sessions")] as unknown as LhMessage[];
}
const NAMES = { "github-copilot": "GitHub Copilot", xai: "Grok" } as Record<string, string>;
const ENDS: Record<string, { end: () => string | undefined; text: string; inBackground?: boolean }> = {
 "background use off": { inBackground: true, end: () => { background = false; connectionChanged(); return undefined; }, text: "background use is off in this app. Enable it in Providers to run this work. No API-key fallback was used." },
 "a changed account": { end: () => { epoch++; connectionChanged(); return undefined; }, text: "request cancelled or connection closed. No API-key fallback was used." },
 "a sign-in error": { end: () => "RAW PROVIDER TEXT invalid_grant", text: "authorization could not be refreshed. Retry or reconnect in Providers. No API-key fallback was used." },
};
for (const provider of NATIVE_SUBSCRIPTIONS) for (const [name, { end, text, inBackground }] of Object.entries(ENDS)) test(`${provider.providerId}, ${name} before the request: one post, and the message names this provider`, { timeout: 20_000 }, async () => {
 background = true; epoch++; revision++; fetches = 0; leases.length = 0; onLease = () => undefined;
 await refreshSubscriptionModels();
 const model = piModels().getModels(provider.providerId)[0]!.id;
 const { id } = chatStore.createChat("Tides");
 chatStore.saveSettings(id, { model: { provider: provider.logicalId, id: model } });
 const seed = owedInBackground(provider.logicalId, model);
 chatStore.saveMessages(id, inBackground ? seed : seed.slice(0, 4));
 const saved = () => chatStore.getChat(id)!.messages;
 const posts: string[] = [];
 const page = new SessionModel({ chatId: id, initialMessages: saved(), fetch: (async (url: string, init?: RequestInit) => {
  const request = new Request(`http://127.0.0.1${url}`, init);
  if (init?.method === "POST") { posts.push(JSON.parse(String(init.body)).input.type); return handleChatRequest(request); }
  return (url.includes("/stream") ? readStream : readChat)(request, { params: Promise.resolve({ id }) });
 }) as typeof fetch });
 const settled = async () => { for (let i = 0; i < 400 && isTurnRunning(id); i++) await new Promise((done) => setTimeout(done, 5)); assert(!isTurnRunning(id)); };
 onLease = () => { onLease = () => undefined; return end(); };
 if (inBackground) await page.continueIfOwed(saved()); else await page.send({ type: "text", text: "Go" });
 for (let i = 0; i < 3; i++) { await settled(); const record = await page.readRecord(); if (record) await page.continueIfOwed(record.messages); }
 await settled();
 assert.deepEqual([posts, leases, fetches], [[inBackground ? "continue" : "text"], [inBackground === true], 0]);
 const message = `${NAMES[provider.providerId]} ${text}`;
 const last = saved().at(-1) as { role: string; stopReason?: string; errorMessage?: string };
 assert.deepEqual([last.role, last.stopReason, last.errorMessage], ["assistant", "error", message]);
 assert.equal(page.getState().error?.message, message);
 assert(endsInFailedTurn(saved()), "Try again is available");
 assert(!JSON.stringify(saved()).includes("RAW PROVIDER TEXT"));
});
