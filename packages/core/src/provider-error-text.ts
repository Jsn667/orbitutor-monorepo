/** How pi-ai starts a provider's error: "OpenAI API error (401): ", "401: ",
 *  "401 " before a body, or "got status: UNAVAILABLE. " (Google). */
const PREFIX = /^(?:[\w .-]{1,60} error \(([45]\d\d)\): |([45]\d\d): |([45]\d\d) (?=[{"<]|[45]\d\d\b|status code)|got status: [A-Z_]{1,40}\. (?=\{))/;

/** The start of an HTML document. A proxy or a crashed server answers with one. */
const HTML_PAGE = /^\s*<(?:!doctype\s+html|!--|(?:html|head|body)\b)/i;

const LIMIT = /quota|\brate.?limit|billing|credit balance|insufficient (?:balance|credit|funds)/i;
const KEY = /api.?key|unauthori[sz]ed|authentication/i;
const REFUSED_KEY = /\b(?:incorrect|invalid) (?:x-)?api.?key|api.?key (?:is )?(?:not valid|invalid)/i;

const REFUSED = "The provider refused your API key. Check it in Settings, Providers.";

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
	if (status === 401 || KEY.test(words)) return REFUSED;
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

/** The known key formats, and a key that a provider covers in part ("****1234").
 *  The list cannot have each format, so a long word with a digit counts too. */
const KEY_PART = /(?:\b(?:c?sk-|gsk_|xai-|AIza|fw_|hf_|nvapi-|tgp_|vck_)|\*{3,})[\w*.-]*[\w*-]|\bBearer\s+[^\s"',]+|[\w-]{32,}/g;

const KNOWN_KEY = /^(?:c?sk-|gsk_|xai-|AIza|fw_|hf_|nvapi-|tgp_|vck_|\*)/;
/** A long name with no digit, or a short word after "Bearer". */
const ORDINARY_WORDS = /^(?:[A-Za-z_-]{32,}|Bearer\s+[a-z]{1,16}[.,;:]?)$/;

export function hideKeys(text: string): string {
	return text.replace(KEY_PART, (part) => (ORDINARY_WORDS.test(part) && !KNOWN_KEY.test(part) ? part : "(key hidden)"));
}

/** The provider error that the app can save and send to a page. The text of a
 *  refused key can have the key in any format, so nothing of it stays. */
export function savedProviderError(text: string): string {
	return providerErrorText(text)?.known === REFUSED ? "401 status code (no body)" : hideKeys(text);
}

/** The same rule for the messages of a lesson that an older app version saved.
 *  It changes the given messages. */
export function hideKeysInErrors(messages: readonly unknown[] | undefined): void {
	for (const message of messages ?? []) {
		const failed = message as { errorMessage?: unknown } | null;
		if (typeof failed?.errorMessage === "string") failed.errorMessage = savedProviderError(failed.errorMessage);
	}
}
