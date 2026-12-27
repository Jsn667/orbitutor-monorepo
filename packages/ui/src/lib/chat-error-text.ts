import { jsonContainer, providerErrorText, readableText } from "./provider-error-text.ts";

/** The texts that `fetch` throws when the request never reaches the server. */
const UNREACHABLE = new Set([
	"Failed to fetch", // Chrome
	"Load failed", // Safari
	"NetworkError when attempting to fetch resource.", // Firefox
]);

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

/** A provider can put a part of the learner's key in its text. This list has the
 *  known key formats and "****1234". It cannot have each format. */
const KEY_PART = /(?:\b(?:c?sk-|gsk_|xai-|AIza|fw_|hf_|nvapi-|tgp_|vck_)|\*{3,})[\w*.-]*[\w*-]/g;

/** The text of the chat's error banner. The message is a browser's own text, the
 *  body of the server's answer, or the error of the model's provider. */
export function chatErrorText(message: string | undefined): string {
	return explain(message).replace(KEY_PART, "(key hidden)");
}

function explain(message: string | undefined): string {
	if (!message) return GENERAL;
	if (UNREACHABLE.has(message)) return "The app could not reach the server. Check your connection, and then try again.";
	const provider = providerErrorText(message);
	if (provider) return provider.known ?? withDetail(provider.message);
	if (!jsonContainer(message)) return withDetail(readableText(message, false));
	const error = serverError(message);
	return SERVER_REFUSALS.get(error) ?? withDetail(error);
}

function withDetail(text: string): string {
	return text ? `Something went wrong: ${text}` : GENERAL;
}
