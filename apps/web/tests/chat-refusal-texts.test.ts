/**
 * The shared chat (@orbitutor/ui) knows two of this server's refusals by
 * their exact text. A new text here must reach the chat too.
 */
import assert from "node:assert/strict";
import { it } from "node:test";
import { chatErrorText, isSignInRefusal } from "@orbitutor/ui/lib/chat-error-text.ts";
import { BUSY_MESSAGE } from "../server/shutdown.ts";
import { UNAUTHORIZED_MESSAGE } from "../server/with-user.ts";

it("the chat does not repeat the busy message's promise of a retry", () => {
	assert.equal(chatErrorText(JSON.stringify({ error: BUSY_MESSAGE })), "OrbiTutor is busy. Wait a moment, and then try again.");
});

it("the chat knows the sign-in refusal", () => {
	assert.equal(isSignInRefusal(JSON.stringify({ error: UNAUTHORIZED_MESSAGE })), true);
});
