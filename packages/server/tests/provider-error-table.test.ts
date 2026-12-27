/** Both sides of the rule for error texts: a provider's error never keeps its
 *  words, and the app's own error keeps its true text. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { looksLikeProviderError, savedErrorText, savedProviderError } from "@orbitutor/core/provider-error-text";
import { cleanStoredErrors } from "@orbitutor/core/saved-errors";

const KEY = "The provider refused your API key. Check it in Settings, Providers.";
const LIMIT = "You reached the usage limit of your provider. Check your account there, or try again later.";
const CONTENT = "The provider blocked this message because of its content rules.";
const DOWN = "The provider is not available now. Try again later.";
const REGION = "The provider does not offer this model in your region.";
const SIGN_IN = "Claude Code is not signed in. Run /login in Claude Code, and then try again.";
const HIDDEN = "The app does not show this error, because it can have a part of a key.";
const refused = (status: number) => `The provider refused the request (error ${status}). Try again, or choose another model.`;
const UUID = "3f2b8c1e-1234-4a5b-9c8d-1234567890ab";
const HASH = "a1b2c3d4".repeat(8);

const PROVIDER = [
	// The older model library saved "<status> <the provider's message>".
	["429 Rate limit reached for QXKEYPLAINabcdef. ZEBRAQUARTZ", LIMIT],
	["401 Bad value QXKEYPLAINabcdef", KEY],
	["401 bad value QXKEYPLAINabcdef", KEY],
	["400 (QXKEYPLAINabcdef)", refused(400)],
	["400: QXKEYPLAINabcdef", refused(400)],
	["503 Service Unavailable", DOWN],
	["Incorrect API key provided: QXKEYPLAINabcdef", KEY],
	['403: {"message":"Not in this region"}', REGION],
	["451 Not in your territory", REGION],
	['400: {"message":"Your country is not supported"}', REGION],
	['400: {"message":"This model is not available in your region"}', REGION],
	['400: {"message":"User location is not supported for the API use."}', REGION],
	['400: {"message":"Invalid schema: region of image"}', refused(400)],
	['400: {"message":"Write about the country and its network"}', refused(400)],
	// Only the Claude tool has the sign-in cause: another provider can use the words too.
	['403: {"message":"Input flagged","metadata":{"flagged_input":"How does an OAuth token work?"}}', CONTENT],
	['503: {"message":"OAuth token service down"}', DOWN],
	['401: {"message":"OAuth token has expired"}', KEY],
	["API Error: 503 Service down", DOWN],
	["Invalid API key · Please run /login", SIGN_IN],
	["API Error: 401 OAuth token has expired. Please run /login", SIGN_IN],
	['Failed to authenticate. API Error: 401 {"error":{"message":"OAuth token has expired"}}', SIGN_IN],
] as const;

/** No sign of a provider, but a word that can be a key. */
const POSSIBLE_KEYS = [
	"apikey=abcd1234", "api_key abcd1234", "api-key: abcd1234", "x-api-key abcd1234", "X_API_KEY=abcd1234", "access_token=abcd1234", "Invalid token: abcd1234",
	`key: ${UUID}`, `Bad value ${HASH}`, `Bad value ${HASH}.pdf5`, `Bad value ab-${HASH}`, "Bad value sk-abcd in notes.pdf",
	`Bad value ${HASH} in /data/notes.pdf`, `Bad value abcdefgh1234567-abcdefgh12345678`,
];

const OWN = [
	`Chat not found: ${UUID}`,
	`Plugin task ${UUID} failed`,
	`Job ${UUID} was interrupted by a restart`,
	"File not found: chapter-1-introduction-to-linear-algebra.pdf",
	"ENOENT: no such file or directory, stat '/Users/me/lecture-notes-on-linear-algebra-week-03.pdf'",
	`ENOENT: no such file or directory, open '/data/img/${HASH}'`,
	`ENOENT: no such file or directory, open 'C:\\data\\${HASH}'`,
	...["pdf", "jpg", "htm", "doc", "ppt", "ts", "mjs", "tsx", "mp3"].map((end) => `File not found: ${HASH}.${end}`),
	"Bad value abcdefgh1234567-abcdefgh1234567",
	`No upload u_${"a1".repeat(16)}`,
	"model gemini-2.5-flash-preview-native-audio-dialog is unavailable",
	"The plan token: step1a is not known",
	"HTTP 404 Not Found",
	"No openrouter key is set",
	"404",
	"The page has 404 words",
	`Bad value ${"abcdefgh".repeat(5)}`,
	`Bad value ${"12345678".repeat(5)}`,
];

for (const [text, expected] of PROVIDER) {
	test(`a provider's error: ${text}`, () => {
		assert.equal(savedErrorText(text), expected);
		assert.equal(savedProviderError(text), expected);
		assert.equal(savedErrorText(expected), expected, "a saved text stays");
	});
}

for (const text of POSSIBLE_KEYS) {
	test(`a possible key: ${text}`, () => {
		assert.equal(savedErrorText(text), HIDDEN);
		assert.equal(looksLikeProviderError(HIDDEN) && savedProviderError(HIDDEN) === HIDDEN, true, "a saved text stays");
	});
}

for (const text of OWN) {
	test(`the app's own error: ${text}`, () => {
		assert.equal(savedErrorText(text), text);
		assert.deepEqual(cleanStoredErrors({ error: `PDF failed: ${text}` }), { error: `PDF failed: ${text}` });
	});
}
