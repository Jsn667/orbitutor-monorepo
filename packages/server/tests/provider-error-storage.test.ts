/** A provider can put a part of the learner's key in its error text. Thus the app
 *  saves a fixed text for each error, and never the provider's own words. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { savedErrorText, savedProviderError } from "@orbitutor/core/provider-error-text";
import { cleanJobErrors } from "@orbitutor/core/saved-errors";
import { piEngineForSpec, piModels } from "../src/agent/models.ts";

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
const STOPPED = "The provider stopped the reply because of an error. Try again.";
const refused = (status: number) => `The provider refused the request (error ${status}). Try again, or choose another model.`;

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
	['403: {"message":"This is not permitted"}', refused(403)],
	["413 <html><body>413 Request Entity Too Large</body></html>", refused(413)],
	["Invalid token: abcd1234", STOPPED],
	["Cannot generate limited output", STOPPED],
	["The selected custom model is unavailable.", "The selected custom model is unavailable."],
] as const) {
	test(`the saved text for: ${text.slice(0, 70).replace(/\n/g, " ")}`, () => {
		assert.equal(savedProviderError(text), expected);
		assert.equal(savedProviderError(expected), expected, "a saved text does not change");
		assert.equal(savedErrorText(expected), expected);
	});
}

test("the app's own error texts stay", () => {
	for (const text of ["The model refused to complete the request", "claude CLI failed to start", "No openrouter key is set", "The model call failed.", "claude CLI not found at /Users/me/.nvm/versions/node/v26.1.0/bin/claude"]) {
		assert.equal(savedErrorText(text), text);
	}
});

test("an older job shows no words of the provider", () => {
	const raw = `401: {"message":"Incorrect API key provided: ${SECRET}"}`;
	assert.deepEqual(cleanJobErrors({ error: raw, result: { brief: `Research failed: ${raw}`, sources: [] } }), { error: KEY, result: { brief: `Research failed: ${KEY}`, sources: [] } });
	assert.deepEqual(cleanJobErrors({ error: `FAILED: ${raw}`, result: { svg: "", notes: `FAILED: ${raw}` } }), { error: `FAILED: ${KEY}`, result: { svg: "", notes: `FAILED: ${KEY}` } });
	const good = { result: { brief: `A finding about ${"a1".repeat(20)}`, sources: [] } };
	assert.deepEqual(cleanJobErrors(structuredClone(good)), good, "a good result does not change");
});
