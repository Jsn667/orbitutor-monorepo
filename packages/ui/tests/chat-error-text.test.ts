import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chatErrorText, isSignInRefusal } from "../src/lib/chat-error-text.ts";

const UNREACHABLE = "The app could not reach the server. Check your connection, and then try again.";

describe("chatErrorText: the browser cannot reach the server", () => {
	for (const [browser, text] of [
		["Chrome", "Failed to fetch"],
		["Safari", "Load failed"],
		["Firefox", "NetworkError when attempting to fetch resource."],
	]) {
		it(`replaces the text of ${browser}`, () => {
			assert.equal(chatErrorText(text), UNREACHABLE);
		});
	}

	it("keeps any other plain text", () => {
		assert.equal(chatErrorText("A turn is already running"), "Something went wrong: A turn is already running");
		assert.equal(chatErrorText("Failed to fetch local asset: 404"), "Something went wrong: Failed to fetch local asset: 404");
	});

	it("asks for a new attempt when there is no text", () => {
		assert.equal(chatErrorText(""), "Something went wrong. Try again.");
		assert.equal(chatErrorText(undefined), "Something went wrong. Try again.");
	});
});

describe("chatErrorText: the server refuses", () => {
	const GENERAL = "Something went wrong. Try again.";

	it("says that the server is not available", () => {
		assert.equal(chatErrorText('{"error":"Service unavailable."}'), "The server is not available now. Wait a moment, and then try again.");
	});

	it("shows another text of the error field", () => {
		assert.equal(chatErrorText('{"error":"A turn is already running"}'), "Something went wrong: A turn is already running");
	});

	it("hides any other JSON object or array", () => {
		for (const body of ["{}", '{"message":"boom"}', '{"error":{"code":1}}', '{"error":""}', "[]", '[{"error":"x"}]']) {
			assert.equal(chatErrorText(body), GENERAL, body);
		}
	});

	it("hides an HTML page", () => {
		for (const page of [
			"<!DOCTYPE html><html><body>502 Bad Gateway</body></html>",
			"\n  <!doctype html>\n<title>Error</title>",
			'<html lang="en"><body>Error</body></html>',
			"<!-- proxy --><html></html>",
			"<head><title>504</title></head>",
			"<body>504</body>",
		]) {
			assert.equal(chatErrorText(page), GENERAL, page);
		}
	});

	it("keeps a plain text that only looks like markup or JSON", () => {
		for (const text of ["<tool> is not known", "{not json", "503", "null"]) {
			assert.equal(chatErrorText(text), `Something went wrong: ${text}`);
		}
	});
});

describe("chatErrorText: the hosted server refuses", () => {
	// The server's text says "Retrying…", but the app's retries are over when the banner shows it.
	it("does not say that the app still retries when the server is busy", () => {
		assert.equal(chatErrorText('{"error":"OrbiTutor is busy. Retrying…"}'), "OrbiTutor is busy. Wait a moment, and then try again.");
	});

	it("says that the learner is signed out", () => {
		assert.equal(chatErrorText('{"error":"Sign-in required."}'), "You are signed out. Sign in, and then try again. Your text stays on this page.");
	});

	it("knows the sign-in refusal from any other message", () => {
		assert.equal(isSignInRefusal('{"error":"Sign-in required."}'), true);
		for (const message of [undefined, "", "Sign-in required.", '{"error":"Service unavailable."}', '{"error":{"message":"Sign-in required."}}', "null"]) {
			assert.equal(isSignInRefusal(message), false, message);
		}
	});
});

describe("chatErrorText: the provider refuses", () => {
	const KEY = "The provider refused your API key. Check it in Settings, Providers.";
	const LIMIT = "You reached the usage limit of your provider. Check your account there, or try again later.";
	const MODEL = "This model is not available anymore. Open Settings and choose another model.";
	const DOWN = "The provider is not available now. Try again later.";
	const google = (code: number, message: string, status: string) => JSON.stringify({ error: { code, message, status } });

	// The formats of pi-ai: the body alone (Google), "<status> <body>" (Anthropic),
	// "<status>: <body>" (OpenAI-compatible) and "<name> API error (<status>): <text>".
	for (const [name, message, expected] of [
		["Google, a key that is not valid", google(400, "API key not valid. Please pass a valid API key.", "INVALID_ARGUMENT"), KEY],
		["Google, a body inside the message", google(400, google(400, "API key not valid.", "INVALID_ARGUMENT"), "Bad Request"), KEY],
		["Google, the quota", google(429, "Resource has been exhausted.", "RESOURCE_EXHAUSTED"), LIMIT],
		["Google, overloaded", google(503, "The model is overloaded.", "UNAVAILABLE"), DOWN],
		["Anthropic, the key", '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"},"request_id":"req_1"}', KEY],
		["Anthropic, no credit", '400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low."}}', LIMIT],
		["Anthropic, the model", '404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-0"}}', MODEL],
		["Anthropic, overloaded", '529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', DOWN],
		["OpenAI-compatible, the key", '401: {"code":"invalid_api_key","message":"Incorrect API key provided: sk-abcd"}', KEY],
		["OpenAI, plain text", "OpenAI API error (401): 401 Incorrect API key provided: sk-abcd", KEY],
		["OpenAI, the limit", "OpenAI API error (429): 429 Too many requests", LIMIT],
		["Mistral, down", "Mistral API error (502): Bad gateway", DOWN],
	]) {
		it(name, () => assert.equal(chatErrorText(message), expected));
	}

	it("shows only the provider's message for any other error", () => {
		const text = "This model's maximum context length is 512 tokens.";
		const expected = `Something went wrong: ${text}`;
		assert.equal(chatErrorText(google(400, text, "INVALID_ARGUMENT")), expected);
		assert.equal(chatErrorText(`400: ${JSON.stringify({ code: 400, message: text })}`), expected);
		assert.equal(chatErrorText(`400 ${JSON.stringify({ error: { message: text }, request_id: "req_1" })}`), expected);
	});

	it("hides a body that has no message or that is cut", () => {
		for (const message of ['400 {"type":"error"}', '400: {"message":"', "Mistral API error (422): []"]) {
			assert.equal(chatErrorText(message), "Something went wrong. Try again.", message);
		}
	});

	it("keeps a plain text that names no known cause", () => {
		assert.equal(chatErrorText("400 status code (no body)"), "Something went wrong: 400 status code (no body)");
	});

	it("names the key or the model only when the provider does", () => {
		const flagged = "Your chosen model requires moderation and your input was flagged";
		const tools = "No endpoints found that support tool use";
		const region = "Country, region, or territory not supported";
		assert.equal(chatErrorText(`403: ${JSON.stringify({ code: 403, message: flagged })}`), `Something went wrong: ${flagged}`);
		assert.equal(chatErrorText(`404: ${JSON.stringify({ code: 404, message: tools })}`), `Something went wrong: ${tools}`);
		assert.equal(chatErrorText(`403 ${JSON.stringify({ error: { message: region } })}`), `Something went wrong: ${region}`);
		assert.equal(chatErrorText('403 {"error":{"message":"Your API key does not have permission."}}'), KEY);
		assert.equal(chatErrorText("404 status code (no body)"), MODEL);
		assert.equal(chatErrorText("401 status code (no body)"), KEY);
	});

	it("shows no part of a key", () => {
		assert.equal(chatErrorText("Incorrect API key provided: sk-abcd1234"), KEY);
		assert.equal(chatErrorText('400 {"error":{"message":"Invalid token: sk-abcd1234."}}'), "Something went wrong: Invalid token: (key hidden).");
		for (const key of ["sk-proj-a_b-c1234", "sk-ab**********yz", "gsk_abcd1234", "xai-abcd1234", "AIzaSyAbcd-1234", "csk-abcd1234", "fw_abcd1234", "hf_abcd1234", "nvapi-abcd1234", "tgp_v1_abcd1234", "vck_abcd1234", "****1234", "sk-...wxyz"]) {
			for (const message of [`Bad value ${key} here`, JSON.stringify({ error: `Bad value ${key} here` })]) {
				assert.equal(chatErrorText(message), "Something went wrong: Bad value (key hidden) here");
			}
		}
		assert.equal(chatErrorText("The task-list-items failed"), "Something went wrong: The task-list-items failed");
	});

	it("hides a web page after a status or inside a message", () => {
		const page = "<html><body>413 Request Entity Too Large</body></html>";
		for (const message of [`413 ${page}`, `413: ${page}`, `OpenAI API error (413): 413 ${page}`, google(413, page, "Request Entity Too Large")]) {
			assert.equal(chatErrorText(message), "Something went wrong. Try again.", message);
		}
	});

	it("reads an error inside a Google reply", () => {
		assert.equal(chatErrorText(`got status: UNAVAILABLE. ${google(503, "The model is busy.", "UNAVAILABLE")}`), DOWN);
	});

	it("reads a text in `error` or `detail` after a status", () => {
		assert.equal(chatErrorText('400 {"error":"The image is too large."}'), "Something went wrong: The image is too large.");
		assert.equal(chatErrorText('422: {"detail":"The image is too large."}'), "Something went wrong: The image is too large.");
	});

	it("keeps a message that starts with a name in brackets", () => {
		assert.equal(chatErrorText(google(400, "[Safety] The input was blocked.", "INVALID_ARGUMENT")), "Something went wrong: [Safety] The input was blocked.");
	});

	it("does not take other words and numbers for a cause", () => {
		for (const text of ["Cannot generate limited output", "512 tokens is the maximum", "200 {}"]) {
			assert.equal(chatErrorText(text), `Something went wrong: ${text}`);
		}
	});

	it("is fast on a long text", () => {
		const start = performance.now();
		for (const part of ["a ", "<!---->", " error (", "[", '{"error":']) chatErrorText(part.repeat(200_000));
		assert.ok(performance.now() - start < 2000);
	});
});
