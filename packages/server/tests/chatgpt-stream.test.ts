// The shared ChatGPT stream (ADR 0002) with a fake bridge: no Electron, no
// desktop process. The desktop's own tests (apps/desktop/tests/chatgpt-stream
// .test.ts) cover the stream through the desktop bridge.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { normalizeContext, type Api, type Model } from "@earendil-works/pi-ai";
import { piModels } from "@orbitutor/server/agent/models.ts";
import { chatGPTStream, type ChatGPTBridge } from "@orbitutor/server/agent/chatgpt-stream.ts";
import type { AdmissionScope, NoDispatchKind } from "@orbitutor/server/agent/subscription-request-cycle.ts";

const originalKey = process.env.OPENAI_API_KEY;
before(() => { process.env.OPENAI_API_KEY = "sk-ambient-must-never-be-used"; });
after(() => { if (originalKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = originalKey; });

const base = piModels().getModel("openai", "gpt-5") as Model<"openai-responses">;
const model = { ...base, provider: "chatgpt" } as Model<Api>;
const usage = { input_tokens: 10, output_tokens: 4, total_tokens: 14, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
const completed = { type: "response.completed", response: { id: "resp_fake", status: "completed", output: [], usage } };
const context = () => normalizeContext({ systemPrompt: "Fake teacher", messages: [{ role: "user", content: [{ type: "text", text: "Hello" }], timestamp: 1 }] });

/** A bridge that records its calls. */
function fakeBridge(over: Partial<ChatGPTBridge> = {}) {
	const calls: string[] = [];
	const scope = { accountId: "fake", epoch: 1, authorityRevision: 1, selectedModelId: model.id } as unknown as AdmissionScope;
	const bridge: ChatGPTBridge = {
		scope: (id) => { calls.push(`scope:${id}`); return scope; },
		scopeCurrent: () => true,
		lease: async (_scope, background) => { calls.push(`lease:${background}`); return { accessToken: "fake-oauth-token" }; },
		denial: async () => { calls.push("denial"); return "other"; },
		abortController: (background) => { calls.push(`abort:${background}`); return { controller: new AbortController(), release: () => calls.push("release") }; },
		...over,
	};
	return { bridge, calls };
}

async function run(bridge: ChatGPTBridge, lifecycle?: Parameters<typeof chatGPTStream>[2]) {
	const requests: { authorization: string | null }[] = [];
	const stream = chatGPTStream(bridge, () => false, lifecycle)(model, context(), {
		fetch: async (input, init) => {
			requests.push({ authorization: new Request(input, init).headers.get("authorization") });
			return new Response(`data: ${JSON.stringify(completed)}\n\n`, { headers: { "content-type": "text/event-stream" } });
		},
	});
	const events = [];
	for await (const event of stream) events.push(event);
	return { events, requests, result: await stream.result() };
}

test("the stream sends the bridge's lease token and never the ambient key", async () => {
	const { bridge, calls } = fakeBridge();
	const { events, requests, result } = await run(bridge);
	assert.deepEqual(requests.map((r) => r.authorization), ["Bearer fake-oauth-token"]);
	assert.equal(events.filter((e) => e.type === "done").length, 1);
	assert.equal(result.provider, "chatgpt");
	assert.deepEqual(calls, ["abort:false", `scope:${model.id}`, "lease:false", "release"]);
});

test("a scope that stops being current before dispatch sends nothing and reports the bridge's denial", async () => {
	const kinds: NoDispatchKind[] = [];
	const { bridge, calls } = fakeBridge({ scopeCurrent: () => false, denial: async () => "background" });
	const { requests, result } = await run(bridge, { captured: () => {}, beforeDispatch: () => {}, noDispatch: (kind) => kinds.push(kind) });
	assert.equal(requests.length, 0);
	assert.equal(result.stopReason, "error");
	assert.deepEqual(kinds, ["background"]);
	assert.ok(calls.includes("release"));
});

test("a lease failure gives a fixed message and sends nothing", async () => {
	const { bridge } = fakeBridge({ lease: async () => { throw new Error("expired"); } });
	const { requests, result } = await run(bridge);
	assert.equal(requests.length, 0);
	assert.equal(result.stopReason, "error");
	assert.ok(result.errorMessage && !result.errorMessage.includes("fake-oauth-token"));
});
