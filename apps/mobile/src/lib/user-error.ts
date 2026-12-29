/**
 * Error text for the screen. Rule (AGENTS.md): the phone never shows raw
 * server or exception text. Every error on screen is a UserMessage, and
 * describeError is the only function that makes one from an error.
 *
 * - userMessage(): text that phone code writes for the user (a literal).
 * - UserFacingError: an error that phone code throws with such text.
 * - describeError(): maps every other error. It reads the Mac's refusal
 *   envelopes, HTTP statuses and network failures. It logs anything that
 *   it does not know and shows a plain fallback.
 */
import {
	AUTH_PROVIDER_KEYS,
	CLAUDE_CODE_PROVIDER,
	MODELS_NOT_CONFIGURED_CODE,
	PROVIDER_KEY_MISSING_CODE,
	savedProviderError,
} from "./shared";

declare const userMessageBrand: unique symbol;
/** Text written for the user. Only userMessage() and describeError() make one. */
export type UserMessage = string & { readonly [userMessageBrand]: true };

/** Marks text that phone code wrote for the user. Lint allows only literal or template text here. */
export function userMessage(text: string): UserMessage {
	return text as UserMessage;
}

/** An error that phone code throws with text written for the user. */
export class UserFacingError extends Error {
	readonly userMessage: UserMessage;
	constructor(text: UserMessage) {
		super(text);
		this.name = "UserFacingError";
		this.userMessage = text;
	}
}

const FALLBACK = userMessage("Something went wrong. Try again.");
const NOT_PAIRED = userMessage("This phone is not paired with the computer anymore. Pair again.");
const DESKTOP_ONLY = userMessage(
	"The phone cannot do this yet. Use OrbiTutor on the computer for it.",
);
const MAC_NOT_READY = userMessage(
	"OrbiTutor on the computer is not ready. Wait a moment, and then try again.",
);
const NETWORK = userMessage(
	"The phone lost the connection to the computer. Check that the computer is on and that OrbiTutor is open, and then try again.",
);
const STREAM_DROPPED = userMessage(
	"The connection to the computer dropped before the turn ended. Try again.",
);

/** True for the texts that mean "the phone cannot use the computer now". */
export function isConnectionError(message: UserMessage | null): boolean {
	return message === NETWORK || message === MAC_NOT_READY || message === NOT_PAIRED;
}

const BY_STATUS: Record<number, UserMessage> = {
	401: NOT_PAIRED,
	403: DESKTOP_ONLY,
	404: userMessage("This is not here anymore. Go back and refresh the list."),
	409: userMessage("The teacher is still busy with a turn. Wait a moment, and then try again."),
	413: userMessage("This is too long to send. Make it shorter, and then try again."),
	502: MAC_NOT_READY,
};

/**
 * The phone gateway's own refusal texts (fork electron/phone-access.cjs).
 * SessionModel keeps only the body text of a failed request, not its
 * status, so the phone matches these exact texts.
 */
const GATEWAY_BODIES: Record<string, UserMessage> = {
	"This phone is not paired, or its pairing was removed.": NOT_PAIRED,
	"This action is available only on the desktop.": DESKTOP_ONLY,
	"The LearnHarness server is not reachable.": MAC_NOT_READY,
	// Issue 22 phase E: the renamed fork sends this text. Keep both until
	// every Mac runs the renamed build.
	"The OrbiTutor server is not reachable.": MAC_NOT_READY,
};

/** Practice refusals (issue 06). The session screen offers a sync for them. */
export const PROBLEM_NOT_ACTIVE = userMessage(
	"This problem is not active anymore. Read the session again to see where it stands.",
);
export const PROBLEM_STILL_ACTIVE = userMessage(
	"A problem is still active. Read the session again to see it.",
);
export const PLUGIN_PROBLEM = userMessage(
	"This problem uses a plugin. Work on it in OrbiTutor on the computer.",
);
/** The first screen and "Where lessons run" (issue 12 C). */
export const CHOICE_NOT_SAVED = userMessage("The phone could not save your choice. Try again.");
export const FORGET_FAILED = userMessage("The phone could not forget this computer. Try again.");
/** The phone settings (issue 12 E). */
export const SETTING_NOT_SAVED = userMessage(
	"The phone could not save this setting. Check the free space, and then try again.",
);
export const DISMISS_FAILED = userMessage("The phone could not dismiss the problem. Try again.");

/**
 * The Mac's input refusals (fork src/core/input-events.ts). The Mac answers
 * 400 with `{ error }`, and SessionModel keeps the body text.
 */
const MAC_INPUT_ERRORS: Record<string, UserMessage> = {
	"thinking input targets no active problem": PROBLEM_NOT_ACTIVE,
	"dismiss-problem input targets no active problem": PROBLEM_NOT_ACTIVE,
	"next input requires no active problem": PROBLEM_STILL_ACTIVE,
	"This problem requires its registered submission editor": PLUGIN_PROBLEM,
	// Slice L1: GET /api/practice/steps (packages/server routes/practice/steps.ts).
	"The practice data could not be read.": userMessage(
		"The computer could not read the practice data. Try again later.",
	),
	"The lesson does not exist.": userMessage("This lesson is not on the computer anymore."),
	"The lesson id is missing or not valid.": userMessage(
		"The phone asked for a lesson that is not valid. Go back and open the lesson again.",
	),
	// Slice L2: POST /api/chats with practiceSource (packages/server practice-start.ts).
	"A step is no longer in the lesson plan. Open the plan again.": userMessage(
		"A step is no longer in the lesson plan. Close the plan, and then open it again.",
	),
	"The practice could not start. Try again.": userMessage(
		"The computer could not start the practice. Try again.",
	),
	"The practice steps are not valid.": userMessage(
		"The computer cannot use these practice steps. Update OrbiTutor on the phone.",
	),
};

export const SYNC_FAILED = userMessage("The phone could not read this session. Try again.");

/**
 * Lessons on this phone (issue 12): the refusals (src/solo/lesson-turns.ts), and
 * the texts that the lesson engine saves with a failed reply. A session from
 * the Mac can have the same saved texts, so their messages fit both.
 */
const STOPPED = userMessage("The reply stopped before it was complete. Try again.");
const SIGN_IN = userMessage(
	"Your ChatGPT sign-in is missing or ended. Sign in with ChatGPT again.",
);
const LIMIT = userMessage("You reached the usage limit of your ChatGPT plan. Try again later.");
const NOT_ALLOWED = userMessage("Your ChatGPT account does not allow this. Check your plan.");
const NO_MODEL = userMessage("ChatGPT offers no model that works for this lesson.");
const MODEL_GONE = userMessage(
	"This model is not available anymore. Open Settings and choose another model.",
);
const STEP_GONE = userMessage(
	"A step is no longer in the lesson plan. Close the plan, and then open it again.",
);
const SOLO_TEXTS: Record<string, UserMessage> = {
	"solo:signIn": userMessage("Open Settings, connect a provider, and then try again."),
	"solo:keyMissing": userMessage(
		"The API key of this model is not on the phone. Open Settings, add it in Providers, and then try again.",
	),
	"solo:modelGone": MODEL_GONE,
	// An older version of the app saved these texts with a failed reply.
	"The provider's usage limit is reached.": userMessage(
		"You reached the usage limit of your provider. Check your account there, or try again later.",
	),
	"The provider refused the API key.": userMessage(
		"The provider refused your API key. Check it in Settings, Providers.",
	),
	"The provider does not offer this model.": MODEL_GONE,
	"The provider refused the request.": userMessage(
		"The provider refused this request. The topic or your region can be the cause. Change your message, or choose another model in Settings.",
	),
	"The provider is not available.": userMessage(
		"The provider is not available now. Try again later.",
	),
	"solo:network": userMessage(
		"The phone could not reach ChatGPT. Check your internet connection, and then try again.",
	),
	"solo:limit": LIMIT,
	"solo:notAllowed": NOT_ALLOWED,
	"solo:unavailable": userMessage("ChatGPT is not available now. Try again later."),
	"solo:noModel": NO_MODEL,
	"solo:store": userMessage(
		"The phone cannot open its saved lessons. Close the app and open it again.",
	),
	"solo:full": userMessage(
		"This phone has no space for the lessons. Free some space, and then try again.",
	),
	"solo:newer": userMessage(
		"A newer version of OrbiTutor saved these lessons. Update OrbiTutor on this phone.",
	),
	"solo:save": userMessage(
		"The phone could not save this. Check the free space on the phone, and then try again.",
	),
	"solo:study": userMessage("The phone could not read your study days. Try again."),
	// Practice, folders and deletes on this phone (ADR 0005, slice S8).
	"solo:practiceRead": userMessage("The phone could not read the practice data. Try again later."),
	"solo:practiceStart": userMessage("The phone could not start the practice. Try again."),
	"solo:stepGone": STEP_GONE,
	"solo:lessonGone": userMessage("This session is not on this phone anymore. Refresh the list."),
	"solo:lessonBroken": userMessage(
		"This phone cannot read this session, so it did not change it. The session stays in your list.",
	),
	"solo:lessonNewer": userMessage(
		"A newer version of OrbiTutor saved this session. Update OrbiTutor on this phone.",
	),
	"solo:replyRuns": userMessage(
		"The teacher is still busy in this session. Wait for the reply to end, or stop it, and then delete the session.",
	),
	"solo:assistantRuns": userMessage(
		"An assistant still works for this session. Wait for it to end, or stop it, and then delete the session.",
	),
	"solo:copyBusy": userMessage(
		"Another copy of this session is still busy. Wait for its work to end, and then delete this session.",
	),
	"solo:graphRuns": userMessage(
		"The phone still finishes its work on this session. Wait a moment, and then try again.",
	),
	"solo:notDeleted": userMessage(
		"The phone could not delete this session. It stays in your list. Try again.",
	),
	"solo:folderGone": userMessage("This folder is not on this phone anymore. Refresh the list."),
	"solo:folderFull": userMessage("Move the sessions out first."),
	"solo:folderInside": userMessage("A folder cannot go inside itself or its subfolders."),
	"solo:folderLimit": userMessage(
		"This phone has the most folders it can keep (500). Delete a folder first.",
	),
	"solo:notYet": userMessage("Lessons on this phone cannot do this yet."),
	"The reply stopped before it was complete.": STOPPED,
	"The reply could not be saved.": userMessage(
		"The reply could not be saved. Check the free space, and then try again.",
	),
};
const CHATGPT_PATTERNS: [RegExp, UserMessage][] = [
	[/^ChatGPT plan usage limit reached\./, LIMIT],
	[/^(ChatGPT plan permission is missing|Your ChatGPT session expired)\./, SIGN_IN],
	[/^This ChatGPT account or workspace does not permit/, NOT_ALLOWED],
	[/^The selected model is unavailable for this ChatGPT account\./, NO_MODEL],
	[/^ChatGPT (request cancelled|returned an incomplete response|request failed)/, STOPPED],
];

/** SessionModel's own error texts (fork session-core.ts). */
const SESSION_MODEL_TEXTS: Record<string, UserMessage> = {
	"The connection dropped before the turn completed.": STREAM_DROPPED,
	"Could not sync the saved session.": SYNC_FAILED,
};

/** SessionModel's error texts with a status: "The steer failed (500)." */
const SESSION_MODEL_PATTERNS: [RegExp, UserMessage][] = [
	[
		/^The steer failed \((\d+)\)\.$/,
		userMessage("The teacher did not get your message. Try again."),
	],
	[/^The dismissal failed \((\d+)\)\.$/, DISMISS_FAILED],
];

function fromPattern(message: string): UserMessage | null {
	const chatGPT = CHATGPT_PATTERNS.find(([pattern]) => pattern.test(message));
	if (chatGPT) return chatGPT[1];
	for (const [pattern, text] of SESSION_MODEL_PATTERNS) {
		const m = pattern.exec(message);
		if (!m) continue;
		const status = Number(m[1]);
		// Some statuses have a better text (for example, 401: pair again).
		return status === 401 || status === 403 || status === 502 ? BY_STATUS[status]! : text;
	}
	return null;
}

/** A fixed text of the shared rule for provider errors: it stays the same. */
const fromProvider = (message: string): UserMessage | null =>
	savedProviderError(message) === message ? userMessage(message) : null;

const SLOT_LABELS: Record<string, string> = { strong: "Strong", cheap: "Cheap", vision: "Vision" };

function slotList(slots: string[]): string {
	const names = slots.map((s) => SLOT_LABELS[s] ?? s);
	return names.length <= 1
		? (names[0] ?? "")
		: `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The refusal of a computer with no model access. `next` is what the
 *  learner does after the setup. Null for another body. */
function noModelText(body: unknown, next: string): UserMessage | null {
	if (typeof body !== "object" || body === null) return null;
	const { code, missing } = body as { code?: unknown; missing?: unknown };
	if (
		code !== MODELS_NOT_CONFIGURED_CODE ||
		!Array.isArray(missing) ||
		missing.length === 0 ||
		!missing.every((s) => typeof s === "string")
	)
		return null;
	return userMessage(
		`Your computer has no ${slotList(missing)} model set. In OrbiTutor on the computer, open Settings, select a model, and then ${next}.`,
	);
}

/** The Mac's machine-readable refusal envelopes (fork src/core/settings.ts). */
function fromEnvelope(body: unknown): UserMessage | null {
	if (typeof body !== "object" || body === null) return null;
	const b = body as { code?: unknown; provider?: unknown; error?: unknown };
	const noModel = noModelText(body, "send your message again");
	if (noModel) return noModel;
	if (b.code === PROVIDER_KEY_MISSING_CODE && typeof b.provider === "string") {
		if (b.provider === CLAUDE_CODE_PROVIDER)
			return userMessage(
				"Claude Code is not set up on your computer. In OrbiTutor on the computer, open Settings → Providers and set it up.",
			);
		const label = AUTH_PROVIDER_KEYS.find((p) => p.id === b.provider)?.label ?? b.provider;
		return userMessage(
			`The ${label} API key is missing on your computer. In OrbiTutor on the computer, open Settings → Keys and add it.`,
		);
	}
	if (typeof b.error === "string" && SOLO_TEXTS[b.error]) return SOLO_TEXTS[b.error]!;
	if (typeof b.error === "string" && GATEWAY_BODIES[b.error]) return GATEWAY_BODIES[b.error];
	if (typeof b.error === "string" && MAC_INPUT_ERRORS[b.error]) return MAC_INPUT_ERRORS[b.error];
	return null;
}

/** Why the lessons of this phone refused a request, or null. A computer never sends these codes. */
export function phoneRefusal(error: unknown): UserMessage | null {
	const code = (error as { body?: { error?: unknown } | null } | null)?.body?.error;
	return typeof code === "string" && code.startsWith("solo:") ? (SOLO_TEXTS[code] ?? null) : null;
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

function defaultLog(raw: unknown) {
	console.warn("[user-error] unmapped error:", raw);
}

/**
 * The text that the screen shows for an error. Accepts any thrown value
 * and SessionModel's `{ message }` error state.
 */
export function describeError(
	error: unknown,
	log: (raw: unknown) => void = defaultLog,
): UserMessage {
	if (typeof error === "object" && error !== null) {
		const e = error as {
			userMessage?: unknown;
			status?: unknown;
			body?: unknown;
			message?: unknown;
		};
		// Errors that phone code threw with text written for the user.
		if (
			error instanceof UserFacingError ||
			(error instanceof Error && typeof e.userMessage === "string")
		)
			return e.userMessage as UserMessage;
		// SessionApiError and other HTTP errors: the body first, then the status.
		if (typeof e.status === "number") {
			const known = fromEnvelope(e.body) ?? BY_STATUS[e.status];
			if (known) return known;
		}
		// fetch rejects with a TypeError when the network fails.
		if (error instanceof TypeError) return NETWORK;
		if (typeof e.message === "string" && e.message) {
			const known =
				SESSION_MODEL_TEXTS[e.message] ??
				SOLO_TEXTS[e.message] ??
				GATEWAY_BODIES[e.message] ??
				fromPattern(e.message) ??
				fromProvider(e.message) ??
				fromEnvelope(parseJson(e.message));
			if (known) return known;
		}
	}
	log(error);
	return FALLBACK;
}

/** describeError() for the start of a practice: the learner tapped a button
 *  and sent no message. */
export function describePracticeError(error: unknown): UserMessage {
	const body =
		typeof error === "object" && error !== null ? (error as { body?: unknown }).body : null;
	return noModelText(body, "try again") ?? describeError(error);
}
