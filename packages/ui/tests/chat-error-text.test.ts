import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chatErrorText } from "../src/lib/chat-error-text.ts";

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
