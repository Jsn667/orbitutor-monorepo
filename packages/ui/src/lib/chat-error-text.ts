/** The texts that `fetch` throws when the request never reaches the server. */
const UNREACHABLE = new Set([
	"Failed to fetch", // Chrome
	"Load failed", // Safari
	"NetworkError when attempting to fetch resource.", // Firefox
]);

/** The text of the chat's error banner, from the transport's error message. */
export function chatErrorText(message: string | undefined): string {
	if (!message) return "Something went wrong. Try again.";
	if (UNREACHABLE.has(message)) return "The app could not reach the server. Check your connection, and then try again.";
	return `Something went wrong: ${message}`;
}
