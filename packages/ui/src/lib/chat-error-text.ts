import { jsonContainer, looksLikeProviderError, savedErrorText } from "@orbitutor/core";

/** The texts that `fetch` throws when the request never reaches the server. */
const UNREACHABLE = new Set([
	"Failed to fetch", // Chrome
	"Load failed", // Safari
	"NetworkError when attempting to fetch resource.", // Firefox
]);

/** The start of an HTML document. A proxy or a crashed server answers with one. */
const HTML_PAGE = /^\s*<(?:!doctype\s+html|!--|(?:html|head|body)\b)/i;

const GENERAL = "Something went wrong. Try again.";

/** The refusals of the hosted server, by their exact text (apps/web/server). */
const SIGN_IN_REFUSAL = "Sign-in required.";
const SERVER_REFUSALS = new Map([
	["Service unavailable.", "The server is not available now. Wait a moment, and then try again."],
	// The app retried the request some times before the banner shows. It does not retry again.
	["OrbiTutor is busy. Retrying…", "OrbiTutor is busy. Wait a moment, and then try again."],
	[SIGN_IN_REFUSAL, "You are signed out. Sign in, and then try again. Your text stays on this page."],
]);

/** The server refused because the learner is signed out. */
export function isSignInRefusal(message: string | undefined): boolean {
	return !!message && serverError(message) === SIGN_IN_REFUSAL;
}

/** The text in the `error` field of the server's answer. */
function serverError(body: string): string {
	const { error } = (jsonContainer(body) ?? {}) as { error?: unknown };
	return typeof error === "string" ? error : "";
}

/** The text of the chat's error banner. The message is a browser's own text, the
 *  body of the server's answer, or the error of the model's provider. */
export function chatErrorText(message: string | undefined): string {
	if (!message) return GENERAL;
	if (UNREACHABLE.has(message)) return "The app could not reach the server. Check your connection, and then try again.";
	if (looksLikeProviderError(message) || !jsonContainer(message)) return safeText(HTML_PAGE.test(message) ? "" : message);
	const error = serverError(message);
	return SERVER_REFUSALS.get(error) ?? safeText(error);
}

/** The provider's own words and a text with a possible key get a fixed text. */
function safeText(text: string): string {
	const saved = savedErrorText(text);
	if (looksLikeProviderError(saved)) return saved;
	return saved ? `Something went wrong: ${saved}` : GENERAL;
}
