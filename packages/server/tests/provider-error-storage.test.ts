/** A provider can put a part of the learner's key in its error text. That text
 *  must not reach the lesson record, the page or a log. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { savedProviderError } from "@orbitutor/core/provider-error-text";
import { piEngineForSpec } from "../src/agent/models.ts";

const KEY = "sk-test-abcd1234efgh5678";
const originalFetch = globalThis.fetch;
const originalKey = process.env.OPENROUTER_API_KEY;
afterEach(() => {
	globalThis.fetch = originalFetch;
	if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = originalKey;
});

async function failedReply(status: number, message: string): Promise<{ streamed: AssistantMessage; result: AssistantMessage }> {
	process.env.OPENROUTER_API_KEY = KEY;
	globalThis.fetch = async () => Response.json({ error: { message, code: status } }, { status });
	const { model, streamFn } = piEngineForSpec({ provider: "openrouter", id: "openai/gpt-4o-mini" });
	const stream = await streamFn(model, { messages: [{ role: "user", content: "Hello", timestamp: 1 }] } as never, { apiKey: KEY, maxRetries: 0 } as never);
	let streamed: AssistantMessage | undefined;
	for await (const event of stream) if (event.type === "error") streamed = event.error;
	assert.ok(streamed, "the provider refused the request");
	return { streamed, result: await stream.result() };
}

test("a refused key leaves no part of the key in the reply", async () => {
	const { streamed, result } = await failedReply(401, `Incorrect API key provided: ${KEY}`);
	for (const reply of [streamed, result]) {
		assert.equal(reply.stopReason, "error");
		assert.equal(reply.errorMessage, "401 status code (no body)");
	}
});

test("another provider error keeps its words, without the key", async () => {
	const { streamed } = await failedReply(400, `The value ${KEY} is too long`);
	assert.ok(streamed.errorMessage?.includes("is too long"), streamed.errorMessage);
	assert.ok(!streamed.errorMessage?.includes("abcd1234"), streamed.errorMessage);
});

test("savedProviderError hides keys and changes nothing else", () => {
	for (const text of [
		`401: {"message":"Incorrect API key provided: ${KEY}"}`,
		"OpenAI API error (401): 401 Incorrect API key provided: zz****5678",
		'{"error":{"code":400,"message":"API key not valid. Key: qqqq1111","status":"INVALID_ARGUMENT"}}',
		"Incorrect API key provided: abcd1234",
	]) assert.equal(savedProviderError(text), "401 status code (no body)", text);
	for (const secret of [KEY, "gsk_abcd1234", "****5678", "sk-...wxyz", "a1B2c3D4e5F6a1B2c3D4e5F6a1B2c3D4", "Bearer abc.def-1234", `hf_${"abCdEfGhIj".repeat(4)}`, `sk-${"abCdEfGhIj".repeat(4)}`, `Bearer ${"abCdEfGhIj".repeat(2)}`]) {
		const saved = savedProviderError(`400: {"message":"Bad value ${secret} here"}`);
		assert.equal(saved, '400: {"message":"Bad value (key hidden) here"}', secret);
		assert.equal(savedProviderError(saved), saved, "a second pass changes nothing");
	}
	for (const text of ["An error occurred.", "claude-sonnet-4-5-20250929 is not available", "Bearer authentication is necessary", "a-long-name-without-a-digit-is-not-a-key", "403: {\"message\":\"Your input was flagged\"}", "401 status code (no body)"]) {
		assert.equal(savedProviderError(text), text);
	}
});
