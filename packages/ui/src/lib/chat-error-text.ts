/** The texts that `fetch` throws when the request never reaches the server. */
const UNREACHABLE = new Set([
	"Failed to fetch", // Chrome
	"Load failed", // Safari
	"NetworkError when attempting to fetch resource.", // Firefox
]);

/** The start of an HTML document. A proxy or a crashed server answers with one. */
const HTML_PAGE = /^\s*<(?:!doctype\s+html|!--|(?:html|head|body)\b)/i;

const GENERAL = "Something went wrong. Try again.";

/** How pi-ai starts a provider's error: "401: ", "401 " or "OpenAI API error (401): ". */
const PROVIDER_STATUS = /^(?:[\w .-]{1,60} error \((\d{3})\): |(\d{3}):? )(?=\S)/;

/** The text of the chat's error banner. The message is a browser's own text, the
 *  body of the server's answer, or the error of the model's provider. */
export function chatErrorText(message: string | undefined): string {
	if (!message) return GENERAL;
	if (UNREACHABLE.has(message)) return "The app could not reach the server. Check your connection, and then try again.";
	if (HTML_PAGE.test(message)) return GENERAL;
	const provider = providerErrorText(message);
	if (provider) return provider;
	const body = jsonContainer(message);
	if (!body) return `Something went wrong: ${message}`;
	const { error } = body as { error?: unknown };
	if (error === "Service unavailable.") return "The server is not available now. Wait a moment, and then try again.";
	return typeof error === "string" && error ? `Something went wrong: ${error}` : GENERAL;
}

/** The text for a provider's error, or null for any other message. The words are
 *  the phone's (apps/mobile/src/lib/user-error.ts). A provider can put a part of
 *  the key in its text, so a refused key shows none of it. */
function providerErrorText(message: string): string | null {
	const prefix = PROVIDER_STATUS.exec(message);
	const rest = prefix ? message.slice(prefix[0].length) : message;
	const body = providerBody(rest, prefix !== null);
	if (!prefix && !body) return null;
	const status = Number(prefix?.[1] ?? prefix?.[2] ?? body?.code);
	const words = body ? [body.message, body.type, body.code, body.status].join(" ") : rest;
	if (status === 402 || status === 429 || /quota|rate.?limit|billing|(credit )?balance is/i.test(words))
		return "You reached the usage limit of your provider. Check your account there, or try again later.";
	if (status === 401 || status === 403 || /api.?key|unauthori[sz]ed|authentication/i.test(words))
		return "The provider refused your API key. Check it in Settings, Providers.";
	if (status === 404) return "This model is not available anymore. Open Settings and choose another model.";
	if (status >= 500 || /overloaded/i.test(words)) return "The provider is not available now. Try again later.";
	if (body) return typeof body.message === "string" && body.message ? `Something went wrong: ${body.message}` : GENERAL;
	return /^[[{]/.test(rest) ? GENERAL : null;
}

type ProviderBody = { message?: unknown; type?: unknown; code?: unknown; status?: unknown };

/** The error object in a provider's JSON body. Without a status before it, only
 *  a body with an `error` object is a provider's. Google can put a second body
 *  inside the message. */
function providerBody(text: string, hasStatus: boolean): ProviderBody | null {
	const body = jsonContainer(text) as { error?: unknown } | null;
	if (!body) return null;
	const nested = typeof body.error === "object" && body.error !== null;
	if (!nested && !hasStatus) return null;
	const error = (nested ? body.error : body) as ProviderBody;
	const inner = typeof error.message === "string" ? (jsonContainer(error.message) as { error?: ProviderBody } | null) : null;
	return inner ? { ...error, message: inner.error?.message } : error;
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
