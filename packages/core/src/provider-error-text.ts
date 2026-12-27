/**
 * The texts for an error of a model's provider. The provider's own words can
 * have a part of the learner's key, and a custom endpoint can write anything.
 * Thus the app saves and shows only the fixed texts of this file (threat model,
 * rule 2). The phone has the same rule (apps/mobile/src/solo/engine/entry.ts).
 */
const KEY = "The provider refused your API key. Check it in Settings, Providers.";
const NO_KEY = "This provider has no API key. Add one in Settings, Providers.";
const LIMIT = "You reached the usage limit of your provider. Check your account there, or try again later.";
const MODEL = "This model is not available anymore. Open Settings and choose another model.";
const DOWN = "The provider is not available now. Try again later.";
const TOO_LONG = "This lesson is too long for the model. Choose a model with a larger context window.";
const CONTENT = "The provider blocked this message because of its content rules.";
const REGION = "The provider does not offer this model in your region.";
const IMAGES = "This model does not accept images.";
const NETWORK = "The app could not reach the provider. Check your connection, and then try again.";
const PRIVATE_ADDRESS = "The app cannot use a private or local address for a custom model.";
const STOPPED = "The provider stopped the reply because of an error. Try again.";
/** The model layer throws it when a custom endpoint is gone (agent/models.ts). */
export const CUSTOM_MODEL_GONE = "The selected custom model is unavailable.";

const FIXED = new Set([KEY, NO_KEY, LIMIT, MODEL, DOWN, TOO_LONG, CONTENT, REGION, IMAGES, NETWORK, PRIVATE_ADDRESS, STOPPED, CUSTOM_MODEL_GONE]);
const refused = (status: number) => `The provider refused the request (error ${status}). Try again, or choose another model.`;

/** How pi-ai starts a provider's error: "OpenAI API error (401): ", "401: " or
 *  "401 " before a body, "401 Unauthorized: " or "got status: UNAVAILABLE. ".
 *  The Claude tool can put its own words and "API Error: " before it. */
const PREFIX = /(?:^|\bAPI Error: )(?:[\w .-]{1,60} error \(([45]\d\d)\)|([45]\d\d)(?=: | [{"<]| [45]\d\d\b| status code| [A-Z][A-Za-z ]{2,40}: )|got status: [A-Z_]{1,40}\. (?=\{))/;

const REFUSED_KEY = /\b(?:incorrect|invalid) (?:x-)?api.?key|api.?key (?:is )?(?:not valid|invalid)/i;
const NO_KEY_WORDS = /\bno api key\b|provider is not configured/i;
const KEY_WORDS = /api.?key|unauthori[sz]ed|authentication/i;
const LIMIT_WORDS = /quota|\brate.?limit|billing|credit balance|insufficient (?:balance|credit|funds)/i;
const CAUSES: readonly [RegExp, string][] = [
	[/private or local address/i, PRIVATE_ADDRESS],
	[/context.?(?:length|window)|too many (?:input )?tokens|(?:prompt|input) is too long|input token count/i, TOO_LONG],
	[/content.?(?:policy|filter)|prohibited.?content|moderation|flagged|refused to complete|\bsafety\b|\bsensitive\b/i, CONTENT],
	[/\b(?:country|region|territory)\b|location is not supported/i, REGION],
	[/images?\b.{0,60}\bnot supported|not support.{0,60}\bimages?\b/i, IMAGES],
];
const NETWORK_WORDS = /fetch failed|connection error|connection (?:closed|reset|refused)|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|network|socket|timed? ?out/i;

/** The text to save and to show for an error that came from a provider. */
export function savedProviderError(text: string): string {
	if (isFixedText(text)) return text;
	const status = statusOf(text);
	return causeOf(status, text) ?? (status ? refused(status) : NETWORK_WORDS.test(text) ? NETWORK : STOPPED);
}

function causeOf(status: number, text: string): string | undefined {
	if (status === 402 || status === 429) return LIMIT;
	if (status === 401 || REFUSED_KEY.test(text)) return KEY;
	if (!status && NO_KEY_WORDS.test(text)) return NO_KEY;
	if (status >= 500 || /overloaded/i.test(text)) return DOWN;
	// The body can repeat the learner's message, so the loose words come last.
	for (const [words, cause] of CAUSES) if (words.test(text)) return cause;
	if (LIMIT_WORDS.test(text)) return LIMIT;
	if (KEY_WORDS.test(text)) return KEY;
	// A 404 can also mean a missing feature, for example no tool support.
	if (status === 404 && (/model/i.test(text) || /status code/.test(text))) return MODEL;
	return undefined;
}

function isFixedText(text: string): boolean {
	return FIXED.has(text) || text === refused(Number(/\(error (\d{3})\)/.exec(text)?.[1]));
}

function statusOf(text: string): number {
	const prefix = PREFIX.exec(text);
	const { error } = (jsonContainer(text) ?? {}) as { error?: { code?: unknown } };
	const status = Number(prefix?.[1] ?? prefix?.[2] ?? error?.code ?? /"code":\s*([45]\d\d)\b/.exec(prefix ? text : "")?.[1]);
	return status >= 400 && status < 600 ? status : 0;
}

/** Known key formats, a key that is covered in part, or a long word with a digit
 *  ("u_…" is the id of an upload). */
const KEY_PART = /\b(?:c?sk-|gsk_|xai-|AIza|fw_|hf_|nvapi-|tgp_|vck_)[\w*.-]{4,}|\*{3}[\w-]|\bBearer\s+\S*\d|\b(?!u_)(?=[A-Za-z_-]{0,64}\d)[\w-]{32,}/;
/** A short word with a letter and a digit after its name: "Invalid token: abcd1234". */
const NAMED_KEY = /\b(?:key|token|secret|credential)s?\b["']?(?: is)?[:= ]{1,3}["'(]?(?=[\w*.-]{0,64}\d)(?=[\w*.-]{0,64}[a-z])[\w*.-]{6,}/i;

/** True for a text that has the form of a provider's error, or a key in it.
 *  The app's own error texts do not have it. */
export function looksLikeProviderError(text: string): boolean {
	if (isFixedText(text)) return true;
	const body = jsonContainer(text) as { error?: unknown } | null;
	return PREFIX.test(text) || text.includes("API Error: ") || (typeof body?.error === "object" && body.error !== null) || REFUSED_KEY.test(text) || KEY_PART.test(text) || NAMED_KEY.test(text);
}

/** The rule for a text that can be the app's own, or that an older version saved. */
export function savedErrorText(text: string): string {
	return looksLikeProviderError(text) ? savedProviderError(text) : text;
}

const ABORTED = "Request was aborted";
/** The abort texts of the app, of pi-ai and of `fetch`. */
const ABORT_TEXTS = new Set([ABORTED, "Request aborted", "Request aborted by user", "The operation was aborted", "This operation was aborted", "Worker model request cancelled", "Plugin inference cancelled or disabled"]);

/** The rule for a reply that the learner stopped. pi-ai keeps the provider's
 *  own words there when an error came at the same time. */
export function savedAbortText(text: string): string {
	return ABORT_TEXTS.has(text) ? text : ABORTED;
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
