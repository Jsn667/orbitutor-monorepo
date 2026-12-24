/** The texts that `fetch` throws when the request never reaches the server. */
const UNREACHABLE = new Set([
	"Failed to fetch", // Chrome
	"Load failed", // Safari
	"NetworkError when attempting to fetch resource.", // Firefox
]);

/** The start of an HTML document. A proxy or a crashed server answers with one. */
const HTML_PAGE = /^\s*<(?:!doctype\s+html|!--|(?:html|head|body)\b)/i;

const GENERAL = "Something went wrong. Try again.";

/** The text of the chat's error banner, from the transport's error message.
 *  The message is a browser's own text, or the body of the server's answer. */
export function chatErrorText(message: string | undefined): string {
	if (!message) return GENERAL;
	if (UNREACHABLE.has(message)) return "The app could not reach the server. Check your connection, and then try again.";
	if (HTML_PAGE.test(message)) return GENERAL;
	const body = jsonContainer(message);
	if (!body) return `Something went wrong: ${message}`;
	const { error } = body as { error?: unknown };
	if (error === "Service unavailable.") return "The server is not available now. Wait a moment, and then try again.";
	return typeof error === "string" && error ? `Something went wrong: ${error}` : GENERAL;
}

/** The JSON object or array that the text holds, or null for any other text. */
function jsonContainer(text: string): object | null {
	try {
		const value: unknown = JSON.parse(text);
		return typeof value === "object" ? value : null;
	} catch {
		return null;
	}
}
