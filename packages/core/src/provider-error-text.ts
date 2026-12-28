/**
 * The texts for an error of a model's provider. The provider's own words can
 * have a part of the learner's key, and a custom endpoint can write anything.
 * Thus the app saves and shows only the fixed texts of this file (threat model,
 * rule 2). The phone uses this file too (apps/mobile/src/solo/engine/entry.ts).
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
const CLAUDE_SIGN_IN = "Claude Code is not signed in. Run /login in Claude Code, and then try again.";
const HIDDEN = "The app does not show this error, because it can have a part of a key.";
/** The model layer throws it when a custom endpoint is gone (agent/models.ts). */
export const CUSTOM_MODEL_GONE = "The selected custom model is unavailable.";

const FIXED = new Set([KEY, NO_KEY, LIMIT, MODEL, DOWN, TOO_LONG, CONTENT, REGION, IMAGES, NETWORK, PRIVATE_ADDRESS, STOPPED, CLAUDE_SIGN_IN, HIDDEN, CUSTOM_MODEL_GONE]);
const refused = (status: number) => `The provider refused the request (error ${status}). Try again, or choose another model.`;

/** How pi-ai starts a provider's error: "OpenAI API error (401): ", "401: " or
 *  "401 " before a body or words, or "got status: UNAVAILABLE. ".
 *  The Claude tool can put its own words and "API Error: " before it. */
const PREFIX = /(?:^|\bAPI Error: )(?:[\w .-]{1,60} error \(([45]\d\d)\)|([45]\d\d)(?=:? \S)|got status: [A-Z_]{1,40}\. (?=\{))/;

const REFUSED_KEY = /\b(?:incorrect|invalid) (?:x-)?api.?key|api.?key (?:is )?(?:not valid|invalid)/i;
/** Only for a status that refuses the learner: a body can repeat these words. */
const REGION_WORDS = /\b(?:country|region|territory)\b/i;
/** The Claude tool has its own sign-in, and no key in Settings. */
const needsClaudeSignIn = (text: string) => /run \/login/i.test(text) || (text.includes("API Error: ") && /\boauth token\b/i.test(text));
const NO_KEY_WORDS = /\bno api key\b|provider is not configured/i;
const KEY_WORDS = /api.?key|unauthori[sz]ed|authentication/i;
const LIMIT_WORDS = /quota|\brate.?limit|billing|credit balance|insufficient (?:balance|credit|funds)/i;
const CAUSES: readonly [RegExp, string][] = [
	[/private or local address/i, PRIVATE_ADDRESS],
	[/context.?(?:length|window)|too many (?:input )?tokens|(?:prompt|input) is too long|input token count/i, TOO_LONG],
	[/content.?(?:policy|filter)|prohibited.?content|moderation|flagged|refused to complete|\bsafety\b|\bsensitive\b/i, CONTENT],
	[/\b(?:country|region|territory|location)\b.{0,40}\bnot supported|not (?:available|supported|offered) in your (?:country|region|territory)/i, REGION],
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
	if (needsClaudeSignIn(text)) return CLAUDE_SIGN_IN;
	if (status === 402 || status === 429) return LIMIT;
	if (status === 401 || REFUSED_KEY.test(text)) return KEY;
	if (!status && NO_KEY_WORDS.test(text)) return NO_KEY;
	if (status >= 500 || /overloaded/i.test(text)) return DOWN;
	// The body can repeat the learner's message, so the loose words come last.
	for (const [words, cause] of CAUSES) if (words.test(text)) return cause;
	if ((status === 403 || status === 451) && REGION_WORDS.test(text)) return REGION;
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

/** Known key formats, or a key that is covered in part. */
const KEY_PART = /\b(?:c?sk-|gsk_|xai-|AIza|fw_|hf_|nvapi-|tgp_|vck_)[\w*.-]{4,}|\*{3}[\w-]|\bBearer\s+\S*\d/;
/** A word with a letter and a digit after its name: "Invalid token: abcd1234", "api_key=abcd1234". */
const NAMED_KEY = /(?:\b|_|\bapi)(?:key|token|secret|credential)s?\b["']?(?: is)?[:= ]{1,3}["'(]?(?=[\w*.-]{0,64}\d)(?=[\w*.-]{0,64}[a-z])[\w*.-]{8,}/i;
/** A long word, with the end of a file name. */
const LONG_WORD = /[\w-]{32,}(?:\.(?:pdf|md|txt|png|jpe?g|gif|webp|svg|json|html?|csv|docx?|pptx?|[cm]?[jt]sx?|zip|mp[34])\b)?/g;

/** True for a long word with a long part of letters and digits. A UUID and the
 *  name of a file or a model have short parts. A path, a file name and the id
 *  of an upload ("u_...") are the app's own words. */
function hasLongKey(text: string): boolean {
	for (const { 0: word, index } of text.matchAll(LONG_WORD)) {
		if (word.includes(".") || word.startsWith("u_") || /[/\\]/.test(text.charAt(index - 1))) continue;
		if (word.split(/[-_]/).some((part) => part.length >= 16 && /\d/.test(part) && /[a-z]/i.test(part))) return true;
	}
	return false;
}

/** True for a text that has the form of a provider's error, or that is a fixed
 *  text of this file. The app's own error texts do not have it. */
export function looksLikeProviderError(text: string): boolean {
	if (isFixedText(text)) return true;
	const body = jsonContainer(text) as { error?: unknown } | null;
	return PREFIX.test(text) || text.includes("API Error: ") || (typeof body?.error === "object" && body.error !== null) || REFUSED_KEY.test(text);
}

/** The rule for a text that can be the app's own, or that an older version
 *  saved. Without a sign of a provider, a text with a possible key goes. */
export function savedErrorText(text: string): string {
	if (looksLikeProviderError(text)) return savedProviderError(text);
	return KEY_PART.test(text) || NAMED_KEY.test(text) || hasLongKey(text) ? HIDDEN : text;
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
