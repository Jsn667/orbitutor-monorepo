/** A provider can put a part of the learner's key in its error text. Thus the app
 *  saves a fixed text for each error, and never the provider's own words. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { savedErrorText, savedProviderError } from "@orbitutor/core/provider-error-text";
import { cleanStoredErrors } from "@orbitutor/core/saved-errors";
import { buildSubagentSteer } from "@orbitutor/core/contracts";
import { Agent } from "@earendil-works/pi-agent-core";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { piEngineForSpec, piModels } from "../src/agent/models.ts";
import { runPiTurn } from "../src/server/pi/ui-stream.ts";
import { withSavedErrors } from "../src/agent/saved-provider-errors.ts";

const SECRET = "sk-test-abcd1234efgh5678";
const KEY = "The provider refused your API key. Check it in Settings, Providers.";
const LIMIT = "You reached the usage limit of your provider. Check your account there, or try again later.";
const MODEL = "This model is not available anymore. Open Settings and choose another model.";
const DOWN = "The provider is not available now. Try again later.";
const TOO_LONG = "This lesson is too long for the model. Choose a model with a larger context window.";
const CONTENT = "The provider blocked this message because of its content rules.";
const REGION = "The provider does not offer this model in your region.";
const IMAGES = "This model does not accept images.";
const NETWORK = "The app could not reach the provider. Check your connection, and then try again.";
const HIDDEN = "The app does not show this error, because it can have a part of a key.";
const STOPPED = "The provider stopped the reply because of an error. Try again.";
const refused = (status: number) => `The provider refused the request (error ${status}). Try again, or choose another model.`;

const ABORT_TEXTS = ["Request was aborted", "Request aborted", "Request aborted by user", "The operation was aborted", "This operation was aborted", "Worker model request cancelled", "Plugin inference cancelled or disabled"];

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

async function failedReply(provider: string, answer: () => Response | Promise<Response>) {
	globalThis.fetch = async () => answer();
	const id = piModels().getModels(provider)[0]!.id;
	const { model, streamFn } = piEngineForSpec({ provider, id });
	const stream = await streamFn(model, { messages: [{ role: "user", content: "Hello", timestamp: 1 }] } as never, { apiKey: SECRET, maxRetries: 0 } as never);
	const events: unknown[] = [];
	for await (const event of stream) events.push(event);
	const result = await stream.result();
	assert.equal(result.stopReason, "error");
	assert.ok(!/abcd1234|diagnostics/.test(JSON.stringify([events, result])), "no key and no raw error in an event or in the result");
	return result.errorMessage;
}

for (const provider of ["openrouter", "anthropic", "google", "openai", "radius"]) {
	test(`${provider}: a refused key leaves no part of the key in the reply`, async () => {
		const body = { type: "error", error: { type: "authentication_error", code: 401, message: `Incorrect API key provided: ${SECRET}` } };
		assert.equal(await failedReply(provider, () => Response.json(body, { status: 401 })), KEY);
	});
}

test("another refusal and a lost connection get a fixed text too", async () => {
	assert.equal(await failedReply("openrouter", () => Response.json({ error: { code: 400, message: `The value ${SECRET} is wrong` } }, { status: 400 })), refused(400));
	assert.equal(await failedReply("openrouter", () => { throw new TypeError("fetch failed"); }), NETWORK);
});

const google = (code: number, message: string, status: string) => JSON.stringify({ error: { code, message, status } });
for (const [text, expected] of [
	[google(400, "API key not valid. Please pass a valid API key.", "INVALID_ARGUMENT"), KEY],
	[google(400, google(400, "API key not valid.", "INVALID_ARGUMENT"), "Bad Request"), KEY],
	['400: {"message":"Provider returned error"}\n{"error":"Incorrect API key provided: abcd1234"}', KEY],
	['401: {"message":"Key abcd1234 has a billing problem"}', KEY],
	["401 Unauthorized: The key abcd1234 is revoked", KEY],
	['401: {"message":"Bad token a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4.abcd1234"}', KEY],
	["OpenAI API error (401): 401 Incorrect API key provided: abcd1234", KEY],
	["No API key for provider: openrouter", "This provider has no API key. Add one in Settings, Providers."],
	[google(429, "Resource has been exhausted.", "RESOURCE_EXHAUSTED"), LIMIT],
	['400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low."}}', LIMIT],
	['404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-0"}}', MODEL],
	["404 status code (no body)", MODEL],
	['404: {"message":"No endpoints found that support tool use"}', refused(404)],
	['529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', DOWN],
	[`got status: UNAVAILABLE. ${google(503, "Busy.", "UNAVAILABLE")}`, DOWN],
	['400: {"message":"This model\'s maximum context length is 512 tokens."}', TOO_LONG],
	['400 {"error":{"message":"prompt is too long: 210000 tokens > 200000 maximum"}}', TOO_LONG],
	['403: {"message":"Your chosen model requires moderation and your input was flagged"}', CONTENT],
	['403 {"error":{"message":"Country, region, or territory not supported"}}', REGION],
	['400: {"message":"Image input is not supported"}', IMAGES],
	['403: {"message":"Input flagged","metadata":{"flagged_input":"How does an API key authentication quota work?"}}', CONTENT],
	["The model refused to complete the request", CONTENT],
	["Provider stopped with: SAFETY", CONTENT],
	['503: {"message":"Authentication service unavailable"}', DOWN],
	["Provider is not configured: openrouter", "This provider has no API key. Add one in Settings, Providers."],
	["refusing to connect to a private or local address (localhost)", "The app cannot use a private or local address for a custom model."],
	['403: {"message":"This is not permitted"}', refused(403)],
	['API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"Bad key abcd1234"}}', KEY],
	['Failed to authenticate. API Error: 401 {"type":"error","error":{"message":"Bad value abcd1234"}}', KEY],
	["API Error: Rate limit reached", LIMIT],
	["API Error: Connection error.", NETWORK],
	["413 <html><body>413 Request Entity Too Large</body></html>", refused(413)],
	["Invalid token: abcd1234", STOPPED],
	["Cannot generate limited output", STOPPED],
	["The selected custom model is unavailable.", "The selected custom model is unavailable."],
] as const) {
	test(`the saved text for: ${text.slice(0, 70).replace(/\n/g, " ")}`, () => {
		assert.equal(savedProviderError(text), expected);
		if (/^(?:\{|got|.*API Error|[\w ]*\(?\d{3})/.test(text)) assert.equal(savedErrorText(text), expected, "the rule for older records");
		assert.equal(savedProviderError(expected), expected, "a saved text does not change");
		assert.equal(savedErrorText(expected), expected);
	});
}

test("the app's own error texts stay", () => {
	for (const text of ["The model refused to complete the request", "claude CLI failed to start", "You have hit your limit · resets 3pm", "No openrouter key is set", "The model call failed.", `File not found: /uploads/u_${"a1".repeat(16)}/notes.pdf`, "claude CLI not found at /Users/me/.nvm/versions/node/v26.1.0/bin/claude"]) {
		assert.equal(savedErrorText(text), text);
	}
});

test("an older text with a short key in an unknown format does not stay", () => {
	for (const text of ["Invalid token: abcd1234", "The key abcd1234 is revoked", 'Bad credential "abcd1234"', "The secret is abcd1234"]) assert.equal(savedErrorText(text), HIDDEN, text);
});

for (const provider of ["openrouter", "anthropic", "google", "openai", "radius"]) {
	test(`${provider}: Stop during a refused key leaves no words of the provider`, async () => {
		const stop = new AbortController();
		globalThis.fetch = async () => {
			stop.abort();
			return Response.json({ error: { code: 401, message: `Provider words ${SECRET}` } }, { status: 401 });
		};
		const { model, streamFn } = piEngineForSpec({ provider, id: piModels().getModels(provider)[0]!.id });
		const stream = await streamFn(model, { messages: [{ role: "user", content: "Hello", timestamp: 1 }] } as never, { apiKey: SECRET, maxRetries: 0, signal: stop.signal } as never);
		const result = await stream.result();
		assert.equal(result.stopReason, "aborted");
		assert.equal(ABORT_TEXTS.includes(result.errorMessage!), true, result.errorMessage);
		assert.ok(!/abcd1234|Provider words|diagnostics/.test(JSON.stringify(result)));
	});
}

test("a stopped reply keeps only an abort text of the app, in a new and in an older record", () => {
	const saved = (errorMessage: string) => (cleanStoredErrors({ messages: [{ role: "assistant", stopReason: "aborted", errorMessage, diagnostics: [{ type: "x", error: { message: "Provider words abcd1234" } }] }] }).messages as unknown[])[0];
	for (const text of ["Provider words abcd1234", "401: Provider words", "Request was aborted: abcd1234"]) assert.deepEqual(saved(text), { role: "assistant", stopReason: "aborted", errorMessage: "Request was aborted" }, text);
	for (const text of ABORT_TEXTS) assert.deepEqual(saved(text), { role: "assistant", stopReason: "aborted", errorMessage: text });
});

/** Text and an error in one chunk: the error is on the shared message before the reader sees the text. */
const RAW = `Upstream rejected credential ${SECRET}`;
const sse = (...events: Record<string, unknown>[]) => events.map((event) => `${event.type ? `event: ${event.type}\n` : ""}data: ${JSON.stringify(event)}\n\n`).join("");
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const TEXT_AND_ERROR = {
	openrouter: sse({ id: "x", choices: [{ index: 0, delta: { role: "assistant", content: "Hello" } }] }, { id: "x", error: { code: 401, message: RAW }, choices: [{ index: 0, delta: {}, finish_reason: "error" }] }),
	anthropic: sse({ type: "message_start", message: { id: "m", type: "message", role: "assistant", content: [], model: "m", usage: { input_tokens: 1, output_tokens: 1 } } }, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } }, { type: "error", error: { type: "authentication_error", message: RAW } }),
	openai: sse({ type: "response.created", response: { id: "r" } }, { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "i", role: "assistant", content: [] } }, { type: "response.content_part.added", output_index: 0, content_index: 0, item_id: "i", part: { type: "output_text", text: "", annotations: [] } }, { type: "response.output_text.delta", output_index: 0, content_index: 0, item_id: "i", delta: "Hello" }, { type: "error", code: "invalid_api_key", message: RAW }),
	google: `${sse({ candidates: [{ content: { role: "model", parts: [{ text: "Hello" }] } }] })}${JSON.stringify({ error: { code: 401, message: RAW, status: "UNAUTHENTICATED" } })}\n\n`,
	radius: sse({ type: "start" }, { type: "text_start", contentIndex: 0 }, { type: "text_delta", contentIndex: 0, delta: "Hello" }, { type: "error", reason: "error", usage, errorMessage: RAW }),
};

for (const [provider, body] of Object.entries(TEXT_AND_ERROR)) {
	test(`${provider}: no event of a turn has the raw error, with text and the error in one chunk`, async () => {
		globalThis.fetch = async () => new Response(body, { headers: { "content-type": "text/event-stream" } });
		const models = piModels().getModels(provider);
		const { model, streamFn } = piEngineForSpec({ provider, id: (models.find((m) => provider === "openrouter" && m.api === "openai-completions") ?? models[0]!).id });
		const agent = new Agent({ initialState: { model, systemPrompt: "", tools: [], messages: [{ role: "user", content: "Hi", timestamp: 1 }] }, streamFn, getApiKey: () => SECRET } as never);
		let saved: unknown;
		const turn = runPiTurn({ agent, onFinish: (messages: unknown) => { saved = messages; } } as never);
		const wire = await new Response(turn.subscribe()).text();
		assert.ok(wire.includes("Hello") && wire.includes("message_update"), "the text came first");
		assert.ok(JSON.stringify(saved).includes('"stopReason":"error"'));
		for (const line of [...wire.split("\n"), JSON.stringify(saved)]) assert.ok(!/abcd1234|Upstream rejected/.test(line), line.slice(0, 300));
	});
}

test("an event that the reader keeps stays clean when the raw error comes after it", async () => {
	const { model } = piEngineForSpec({ provider: "openai", id: piModels().getModels("openai")[0]!.id });
	const source = new AssistantMessageEventStream();
	const partial: Record<string, unknown> = { role: "assistant", content: [], stopReason: "pending" };
	source.push({ type: "start", partial } as never);
	const events = (await withSavedErrors(() => source)(model, { messages: [] } as never))[Symbol.asyncIterator]();
	const { value: first } = await events.next();
	assert.deepEqual(first, { type: "start", partial: { role: "assistant", content: [], stopReason: "pending" } }, "no new field without an error");
	// The order of pi-ai: the state, the text, more words of an upstream provider, the event.
	partial.stopReason = "error";
	partial.diagnostics = [{ type: "x", error: { message: RAW } }];
	partial.errorMessage = `429: ${RAW}`;
	(partial.errorMessage as string) += `\n${RAW}`;
	assert.equal((first as { partial: unknown }).partial, partial, "the same object: other code finds a message by its identity");
	assert.deepEqual(JSON.parse(JSON.stringify(first)).partial, { role: "assistant", content: [], stopReason: "error", errorMessage: LIMIT });
	source.push({ type: "error", reason: "error", error: partial } as never);
	const { value: last } = await events.next();
	assert.equal((last as { error: unknown }).error, partial);
	delete partial.durationMs; // The event stream of pi-ai adds it.
	assert.deepEqual(structuredClone(partial), { role: "assistant", content: [], stopReason: "error", errorMessage: LIMIT });
});

test("a part of a reply that goes on has no raw error", async () => {
	const { model } = piEngineForSpec({ provider: "openai", id: piModels().getModels("openai")[0]!.id });
	const partial = { role: "assistant", content: [], stopReason: "stop", diagnostics: [{ type: "retry", error: { message: "Bad key abcd1234" } }] };
	const streamFn = withSavedErrors(() => {
		const stream = new AssistantMessageEventStream();
		stream.push({ type: "start", partial } as never);
		stream.push({ type: "done", reason: "stop", message: { ...partial } } as never);
		return stream;
	});
	const events: string[] = [];
	for await (const event of await streamFn(model, { messages: [] } as never)) events.push(JSON.stringify(event));
	assert.equal(events.length, 2);
	assert.ok(!/abcd1234|diagnostics/.test(events.join()));
});

test("an older plugin job, and the messages that gave a failed result to the teacher, show no words of the provider", () => {
	const raw = "401 Unauthorized: The key abcd1234 is revoked";
	const outcome = { id: "t1", status: "failed" as const, error: { code: "run_error" as const, message: raw } };
	const plugin = () => ({ pluginId: "p", toolName: "make", input: {}, outcome: structuredClone(outcome), text: `Background tool make failed: ${raw}` });
	assert.deepEqual(cleanStoredErrors({ error: raw, result: plugin() }), {
		error: KEY,
		result: { ...plugin(), outcome: { ...outcome, error: { code: "run_error", message: KEY } }, text: `Background tool make failed: ${KEY}` },
	});
	for (const [kind, result] of [
		["research", { brief: `Research failed: ${raw}`, sources: [] }],
		["pdf", { path: "a.pdf", question: "", brief: `PDF failed: the reader crashed — ${raw}`, pagesRead: [], pagesConsulted: [] }],
		["demo", { title: "A demo", html: "", tested: true, notes: `FAILED: the builder crashed — ${raw}` }],
		["visual", { svg: "", notes: `FAILED: ${raw}` }],
		["plugin", plugin()],
	] as const) {
		const steer = buildSubagentSteer({ id: "j1", kind, toolCallId: "c1" }, result as never);
		const before = steer.content as string;
		cleanStoredErrors({ messages: [steer] });
		assert.ok(!JSON.stringify(steer).includes("abcd1234"), kind);
		assert.equal(steer.content, before.replace(raw, KEY), `${kind}: the other words of the message stay`);
	}
	const typed = { role: "user", content: `Why do I see "${raw}"?`, details: { result: { notes: `FAILED: ${raw}` } } };
	assert.deepEqual(cleanStoredErrors({ messages: [structuredClone(typed)] }), { messages: [typed] }, "the learner's own words stay");
});

test("a broken older record does not stop the read, and the rule is fast", () => {
	const broken = { messages: [null, { role: "assistant", errorMessage: "401: Bad key abcd1234" }], sideChats: [null, {}, { messages: [null] }] } as never;
	assert.ok(JSON.stringify(cleanStoredErrors(broken)).includes(KEY));
	for (const details of [null, "x", { result: null }, { result: { outcome: null, text: 1 } }]) cleanStoredErrors({ messages: [{ role: "custom", content: null, details }] });
	assert.equal(cleanStoredErrors({ messages: {}, sideChats: "x" } as never) !== null, true);
	const start = performance.now();
	for (const part of ["*", "** ", "sk-", "a", "a1 ", "image ", "key ", "token a", "API Error: "]) savedErrorText(part.repeat(200_000));
	assert.ok(performance.now() - start < 2000);
});

test("an older job shows no words of the provider", () => {
	const raw = `401: {"message":"Incorrect API key provided: ${SECRET}"}`;
	assert.deepEqual(cleanStoredErrors({ error: raw, result: { brief: `Research failed: ${raw}`, sources: [] } }), { error: KEY, result: { brief: `Research failed: ${KEY}`, sources: [] } });
	for (const start of ["PDF failed: the reader crashed — ", "FAILED: the builder crashed — ", "FAILED: the maker crashed — ", "FAILED: final verification crashed — "]) {
		assert.deepEqual(cleanStoredErrors({ result: { notes: start + "401: Bad key abcd1234" } }), { result: { notes: start + KEY } });
	}
	assert.deepEqual(cleanStoredErrors({ error: "the reader crashed — 401 Unauthorized: The key abcd1234 is revoked" }), { error: `the reader crashed — ${KEY}` }, "a PDF job keeps the reason without its first words");
	assert.deepEqual(cleanStoredErrors({ error: `FAILED: ${raw}`, result: { svg: "", notes: `FAILED: ${raw}` } }), { error: `FAILED: ${KEY}`, result: { svg: "", notes: `FAILED: ${KEY}` } });
	const good = { result: { brief: `A finding about ${"a1".repeat(20)}`, sources: [] } };
	assert.deepEqual(cleanStoredErrors(structuredClone(good)), good, "a good result does not change");
});

test("the causes and their words", () => {
	for (const [text, expected] of [
		["OpenAI API error (418): no", refused(418)], ["OpenAI API error (500): no", DOWN], ["500: no", DOWN], ["402: no", LIMIT],
		["418 I am: no", refused(418)], ["418 418 no", refused(418)], ["418 A teapot: no", refused(418)],
		['{"error":{"code":399}}', STOPPED], ['{"error":{"code":600}}', STOPPED], ["{\"error\":null}", STOPPED], ["null", STOPPED],
		['got status: BAD. {"error":{"code": 418}} x', refused(418)],
		["400: the model has no tools", refused(400)], ["403: authentication", KEY], ["403: unauthorised", KEY], ["403: unauthorized", KEY], ["403: apikey", KEY],
		["Invalid x-api-key", KEY], ["incorrect apikey", KEY], ["apikey invalid", KEY], ["The api key is not valid", KEY],
		["400: ratelimit", LIMIT], ["400: contextlength", TOO_LONG], ["400: too many tokens", TOO_LONG], ["400: too many input tokens", TOO_LONG],
		["400: contentpolicy", CONTENT], ["400: prohibitedcontent", CONTENT], ["400: does not support this image", IMAGES], ["400: does not support any images", IMAGES],
		["timeout", NETWORK], ["time out", NETWORK], ["timed out", NETWORK],
	] as const) assert.equal(savedProviderError(text), expected, text);
});

test("an older text: each key format goes, and an ordinary word stays", () => {
	const letters = "abcdefghijklmnopqrstuvwxyzabcdef";
	const keys = ["sk-", "csk-", "gsk_", "xai-", "AIza", "fw_", "hf_", "nvapi-", "tgp_", "vck_"].map((start) => `${start}abcd`);
	for (const word of [...keys, "***d", "Bearer ab1", "Bearer  ab1", `${letters.slice(1)}1`, `1${letters.slice(1)}`, "key: abcd1234", 'key": "abcd1234"', "Token is 1234abcd", "secret=abcd1234", "credentials: abcd1234"]) assert.equal(savedErrorText(`Value ${word}`), HIDDEN, word);
	for (const word of ["sk-abc", "sk- abcd", "** d", "*** d", "Bearer token", letters, `${letters.slice(2)}1`, "key: abcd123", "key: 12345678", "key: abcdefgh", "keyboard a1b2c3d4"]) assert.equal(savedErrorText(`Value ${word}`), `Value ${word}`, word);
});

test("an older side chat and an older plugin task show no words of the provider", () => {
	const raw = "401: Provider words";
	assert.deepEqual(cleanStoredErrors({ sideChats: [{ messages: [{ error: raw }], contextSnapshot: [{ error: raw }, { text: raw }] }] }), { sideChats: [{ messages: [{ error: KEY }], contextSnapshot: [{ error: KEY }, { text: raw }] }] });
	assert.deepEqual(cleanStoredErrors({ error: { code: "run_error", message: raw } }), { error: { code: "run_error", message: KEY } });
	for (const same of [{ messages: ["text", { role: "assistant", errorMessage: 5 }] }, { result: { brief: `A finding. Research failed: ${raw}` } }, { error: `A note, the reader crashed — ${raw}` }]) assert.deepEqual(cleanStoredErrors(structuredClone(same) as never), same);
});
