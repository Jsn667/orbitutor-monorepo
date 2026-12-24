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
