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
		for (const body of ["{}", '{"message":"boom"}', '{"error":""}', "[]", '[{"error":"x"}]']) {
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
	it("shows a fixed text, not the provider's words", () => {
		const flagged = '403: {"code":403,"message":"Your input was flagged"}';
		assert.equal(chatErrorText(flagged), "The provider blocked this message because of its content rules.");
		assert.equal(chatErrorText("401 status code (no body)"), "The provider refused your API key. Check it in Settings, Providers.");
		assert.equal(chatErrorText('400: {"message":"Bad value sk-abcd1234"}'), "The provider refused the request (error 400). Try again, or choose another model.");
	});

	it("shows a saved text as it is", () => {
		for (const text of ["The provider is not available now. Try again later.", "The provider refused the request (error 400). Try again, or choose another model."]) {
			assert.equal(chatErrorText(text), text);
		}
	});

	it("shows no key in a text of the server", () => {
		for (const message of ["Bad value sk-abcd1234 here", "Incorrect API key provided: abcd1234"]) assert.ok(!chatErrorText(message).includes("abcd1234"));
	});

	it("shows no provider words in the error field of the server's answer", () => {
		assert.equal(chatErrorText('{"error":"429 Rate limit reached for QXKEYPLAINabcdef."}'), "You reached the usage limit of your provider. Check your account there, or try again later.");
		assert.equal(chatErrorText('{"error":"The provider is not available now. Try again later."}'), "The provider is not available now. Try again later.");
	});

	it("is fast on a long text", () => {
		const start = performance.now();
		for (const part of ["a ", "<!---->", " error (", "[", '{"error":', "sk-", "** ", "image "]) chatErrorText(part.repeat(200_000));
		assert.ok(performance.now() - start < 2000);
	});
});
