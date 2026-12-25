import { hideKeys, jsonContainer, providerErrorText, readableText } from "@orbitutor/core/provider-error-text";

/** The texts that `fetch` throws when the request never reaches the server. */
const UNREACHABLE = new Set([
	"Failed to fetch", // Chrome
	"Load failed", // Safari
	"NetworkError when attempting to fetch resource.", // Firefox
]);

const GENERAL = "Something went wrong. Try again.";

/** The text of the chat's error banner. The message is a browser's own text, the
 *  body of the server's answer, or the error of the model's provider. */
export function chatErrorText(message: string | undefined): string {
	return hideKeys(explain(message));
}

function explain(message: string | undefined): string {
	if (!message) return GENERAL;
	if (UNREACHABLE.has(message)) return "The app could not reach the server. Check your connection, and then try again.";
	const provider = providerErrorText(message);
	if (provider) return provider.known ?? withDetail(provider.message);
	const body = jsonContainer(message);
	if (!body) return withDetail(readableText(message, false));
	const { error } = body as { error?: unknown };
	if (error === "Service unavailable.") return "The server is not available now. Wait a moment, and then try again.";
	return withDetail(typeof error === "string" ? error : "");
}

function withDetail(text: string): string {
	return text ? `Something went wrong: ${text}` : GENERAL;
}
