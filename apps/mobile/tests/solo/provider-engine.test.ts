/**
 * The other providers on this phone (issue 12 E): each kind of request goes
 * through our fetch, to the provider's own address, with the learner's key.
 */
import { keyEngine, providerModels, thinkingLevels } from "lh-solo-engine";

import { PROVIDER_HOSTS } from "@/lib/provider-hosts";
import { AUTH_PROVIDER_KEYS } from "@/lib/shared";
import { describeError } from "@/lib/user-error";

const origins = (provider: string) => [
	...new Set(providerModels(provider).map((m) => new URL(m.baseUrl).origin)),
];

it("each provider's addresses are those of the desktop's catalog", () => {
	const { chatgpt: _plan, deepgram: _speech, ...rest } = PROVIDER_HOSTS;
	// tests/solo/phone-search.test.ts checks the search services.
	const hosts = Object.fromEntries(
		Object.entries(rest).filter(([id]) => !id.startsWith("search-")),
	);
	const withModels = AUTH_PROVIDER_KEYS.filter((p) => providerModels(p.id).length > 0);
	expect(hosts).toEqual(Object.fromEntries(withModels.map((p) => [p.id, origins(p.id)])));
});

/** A streamed reply "Hi" in the format of each request kind. */
const sse = (...events: object[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
const named = (...events: { type: string }[]) =>
	events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const usage = { input_tokens: 1, output_tokens: 1 };
const REPLIES: Record<string, { provider: string; body: string; header: string }> = {
	"anthropic-messages": {
		provider: "anthropic",
		header: "x-api-key",
		body: named(
			{ type: "message_start", message: { id: "m", usage } } as { type: string },
			{
				type: "content_block_start",
				index: 0,
				content_block: { type: "text", text: "" },
			} as { type: string },
			{
				type: "content_block_delta",
				index: 0,
				delta: { type: "text_delta", text: "Hi" },
			} as { type: string },
			{ type: "content_block_stop", index: 0 } as { type: string },
			{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage } as { type: string },
			{ type: "message_stop" },
		),
	},
	"google-generative-ai": {
		provider: "google",
		header: "x-goog-api-key",
		body: sse({ candidates: [{ content: { parts: [{ text: "Hi" }] }, finishReason: "STOP" }] }),
	},
	"openai-completions": {
		provider: "groq",
		header: "authorization",
		body:
			sse(
				{ id: "c", choices: [{ index: 0, delta: { content: "Hi" } }] },
				{ id: "c", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
			) + "data: [DONE]\n\n",
	},
	"openai-responses": {
		provider: "xai",
		header: "authorization",
		body: named(
			{
				type: "response.output_item.added",
				output_index: 0,
				item: { type: "message", id: "i", role: "assistant", content: [] },
			} as { type: string },
			{
				type: "response.content_part.added",
				output_index: 0,
				content_index: 0,
				item_id: "i",
				part: { type: "output_text", text: "" },
			} as { type: string },
			{
				type: "response.output_text.delta",
				output_index: 0,
				content_index: 0,
				item_id: "i",
				delta: "Hi",
			} as { type: string },
			{
				type: "response.output_item.done",
				output_index: 0,
				item: {
					type: "message",
					id: "i",
					role: "assistant",
					content: [{ type: "output_text", text: "Hi" }],
				},
			} as { type: string },
			{
				type: "response.completed",
				response: { id: "r", status: "completed", usage: { ...usage, total_tokens: 2 } },
			} as { type: string },
		),
	},
	"mistral-conversations": {
		provider: "mistral",
		header: "authorization",
		body:
			sse(
				{ id: "c", model: "m", choices: [{ index: 0, delta: { content: "Hi" } }] },
				{ id: "c", model: "m", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
			) + "data: [DONE]\n\n",
	},
};

type Reply = { content: { text?: string }[]; stopReason: string; errorMessage?: string };
async function ask(api: string, respond: () => Response) {
	const { provider } = REPLIES[api]!;
	const model = providerModels(provider).find((m) => m.api === api)!;
	const sent: { url: string; headers: Headers }[] = [];
	const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		sent.push({ url: String(input), headers: new Headers(init?.headers) });
		return respond();
	}) as typeof fetch;
	const engine = keyEngine(model, "sk-test", doFetch, thinkingLevels(model)[0]);
	const context = { messages: [{ role: "user", content: "Hello", timestamp: 1 }], tools: [] };
	const stream = engine.streamFn(engine.model, context, { maxRetries: 0 });
	const reply = await (stream as { result(): Promise<Reply> }).result();
	return { reply, sent, provider };
}

it.each(Object.keys(REPLIES))("%s: a reply comes through our fetch, with the key", async (api) => {
	const { reply, sent, provider } = await ask(
		api,
		() =>
			new Response(REPLIES[api]!.body, {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			}),
	);
	expect(reply.errorMessage).toBeUndefined();
	expect(reply.content.map((b) => b.text).join("")).toBe("Hi");
	expect(PROVIDER_HOSTS[provider]).toContain(new URL(sent[0]!.url).origin);
	expect(sent[0]!.headers.get(REPLIES[api]!.header)).toContain("sk-test");
	expect(sent[0]!.url).not.toContain("sk-test");
});

it.each(Object.keys(REPLIES))("%s: a refused key has a saved text of ours", async (api) => {
	const { reply } = await ask(
		api,
		() => new Response('{"error":{"message":"Incorrect API key: sk-test"}}', { status: 401 }),
	);
	expect(reply.stopReason).toBe("error");
	expect(reply.errorMessage).toBe(
		"The provider refused your API key. Check it in Settings, Providers.",
	);
});

// Each SDK writes the status in its own way, so the raw text comes from the SDK.
it.each(Object.keys(REPLIES))("%s: a 403 for a region does not name the key", async (api) => {
	const { reply } = await ask(
		api,
		() => new Response('{"error":{"message":"Your region is not supported"}}', { status: 403 }),
	);
	expect(reply.stopReason).toBe("error");
	const shown = describeError({ message: reply.errorMessage }, () => {});
	expect(shown).toMatch(/not offer this model in your region/);
	expect(shown).not.toMatch(/key/i);
});
