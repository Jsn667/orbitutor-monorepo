import { jsonContainer, looksLikeProviderError, savedProviderError } from "@orbitutor/core/provider-error-text";

/** The texts that `fetch` throws when the request never reaches the server. */
const UNREACHABLE = new Set([
	"Failed to fetch", // Chrome
	"Load failed", // Safari
	"NetworkError when attempting to fetch resource.", // Firefox
]);

/** The start of an HTML document. A proxy or a crashed server answers with one. */
const HTML_PAGE = /^\s*<(?:!doctype\s+html|!--|(?:html|head|body)\b)/i;

const GENERAL = "Something went wrong. Try again.";

/** The text of the chat's error banner. The message is a browser's own text, the
 *  body of the server's answer, or the error of the model's provider. */
export function chatErrorText(message: string | undefined): string {
	if (!message) return GENERAL;
	if (UNREACHABLE.has(message)) return "The app could not reach the server. Check your connection, and then try again.";
	if (looksLikeProviderError(message)) return savedProviderError(message);
	const body = jsonContainer(message);
	if (!body) return withDetail(HTML_PAGE.test(message) ? "" : message);
	const { error } = body as { error?: unknown };
	if (error === "Service unavailable.") return "The server is not available now. Wait a moment, and then try again.";
	return withDetail(typeof error === "string" ? error : "");
}

function withDetail(text: string): string {
	return text ? `Something went wrong: ${text}` : GENERAL;
}
