/** How pi-ai starts a provider's error: "OpenAI API error (401): ", "401: ",
 *  "401 " before a body, or "got status: UNAVAILABLE. " (Google). */
const PREFIX = /^(?:[\w .-]{1,60} error \(([45]\d\d)\): |([45]\d\d): |([45]\d\d) (?=[{"<]|[45]\d\d\b|status code)|got status: [A-Z_]{1,40}\. (?=\{))/;

/** The start of an HTML document. A proxy or a crashed server answers with one. */
const HTML_PAGE = /^\s*<(?:!doctype\s+html|!--|(?:html|head|body)\b)/i;

const LIMIT = /quota|\brate.?limit|billing|credit balance|insufficient (?:balance|credit|funds)/i;
const KEY = /api.?key|unauthori[sz]ed|authentication/i;
const REFUSED_KEY = /\b(?:incorrect|invalid) (?:x-)?api.?key|api.?key (?:is )?(?:not valid|invalid)/i;

interface ProviderError {
	/** The words for a known cause. They are the phone's (apps/mobile/src/lib/user-error.ts). */
	known?: string;
	/** The provider's own words, or "" when a learner cannot read them. */
	message: string;
}

/** What a provider's error means, or null for a message that is not a provider's. */
export function providerErrorText(text: string): ProviderError | null {
	const prefix = PREFIX.exec(text);
	// An SDK can repeat the status: "OpenAI API error (401): 401 Incorrect API key".
	const rest = prefix ? text.slice(prefix[0].length).replace(/^[45]\d\d (?=\S)/, "") : text;
	const body = providerBody(rest, prefix !== null);
	if (!prefix && !body) return REFUSED_KEY.test(text) ? { known: knownCause(401, "", ""), message: "" } : null;
	const message = body ? body.message : readableText(rest, true);
	const status = Number(prefix?.[1] ?? prefix?.[2] ?? prefix?.[3] ?? body?.code);
	// "400 status code (no body)" says nothing without its number.
	const shown = message.startsWith("status code") ? text : message;
	return { known: knownCause(status, message, `${message} ${body?.kind ?? ""}`), message: shown };
}

/** A 403 or a 404 can have another cause (a blocked topic, a missing feature).
 *  Thus it needs the provider's words before it names the key or the model. */
function knownCause(status: number, message: string, words: string): string | undefined {
	if (status === 402 || status === 429 || LIMIT.test(words))
		return "You reached the usage limit of your provider. Check your account there, or try again later.";
	if (status === 401 || KEY.test(words)) return "The provider refused your API key. Check it in Settings, Providers.";
	if (status === 404 && (/model/i.test(message) || !message || message.startsWith("status code")))
		return "This model is not available anymore. Open Settings and choose another model.";
	if (status >= 500 || /overloaded/i.test(words)) return "The provider is not available now. Try again later.";
	return undefined;
}

/** The error in a provider's JSON body. Without a prefix before it, only a body
 *  with an `error` object is a provider's: the app's own server sends a text. */
function providerBody(text: string, hasPrefix: boolean): { message: string; kind: string; code: unknown } | null {
	const body = jsonContainer(text) as Record<string, unknown> | null;
	if (!body) return null;
	const nested = typeof body.error === "object" && body.error !== null;
	if (!nested && !hasPrefix) return null;
	const error = (nested ? body.error : body) as Record<string, unknown>;
	const own = [error.message, error.error, error.detail].find((value) => typeof value === "string") as string | undefined;
	return { message: innerMessage(own ?? ""), kind: [error.type, error.code, error.status].join(" "), code: error.code };
}

/** Google can put a second JSON body inside the message. */
function innerMessage(text: string): string {
	const inner = jsonContainer(text) as { error?: { message?: unknown } } | null;
	const message = inner ? inner.error?.message : text;
	return typeof message === "string" ? readableText(message, true) : "";
}

/** The text, or "" for a web page and, on request, for JSON that is cut. */
export function readableText(text: string, hideJson: boolean): string {
	return HTML_PAGE.test(text) || (hideJson && /^\s*(?:\{|\[\s*[[{"\]])/.test(text)) ? "" : text;
}

/** The JSON object or array that the text holds, or null for any other text. */
export function jsonContainer(text: string): object | null {
	try {
		const value: unknown = JSON.parse(text);
		return typeof value === "object" ? value : null;
	} catch {
		return null;
	}
}
