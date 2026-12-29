/**
 * A message as it travels, and as another device saves it (ADR 0005, sections 2
 * and 9). What this file takes away is not in the content hash. Thus a missing
 * signature makes no false "other text".
 */
import type { LhMessage } from "../native-messages.ts";
import { cleanStoredErrors, cleanToolResult } from "../saved-errors.ts";
import { sizeOf, type Budget, type Size } from "./budget.ts";
import { canonicalJson } from "./hash.ts";
import { detachImages, type ImageBytes } from "./images.ts";
import { BUDGETS, SYNC_LIMITS } from "./limits.ts";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The parts of a reply that only its provider can read. pi-ai reads a signature
 * as JSON and puts the result in the request. Thus a false one can be a system
 * prompt that the learner does not see.
 */
export function withoutSignatures(message: LhMessage): LhMessage {
	if (message.role !== "assistant") return message;
	const content = message.content
		.filter((block) => block.type !== "thinking" || !block.redacted)
		.map((block) => {
			const { thinkingSignature: _thinking, textSignature: _text, thoughtSignature: _thought, redacted: _redacted, ...rest } = block as typeof block & Json;
			return rest as typeof block;
		});
	return { ...message, content };
}

/** The last part of a path of macOS, Linux or Windows. */
export const fileNameOf = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
const FULL_PATH = /^(?:[\\/~]|[A-Za-z]:[\\/])/;
const withFileName = (value: unknown): unknown => (isObject(value) && typeof value.path === "string" && FULL_PATH.test(value.path) ? { ...value, path: fileNameOf(value.path) } : value);
/** The cards show only the file name of a picture or a PDF. Its folder stays on its device. */
function withoutFolders(details: Json): Json {
	const result = withFileName(details.result);
	const next = withFileName(details) as Json;
	if (!isObject(result)) return next;
	return { ...next, result: result.image === undefined ? result : { ...result, image: withFileName(result.image) } };
}

/** What this device adds to the details, and what must not travel. */
function wireDetails(message: LhMessage): LhMessage {
	if (message.role !== "toolResult" && message.role !== "custom") return message;
	if (!isObject(message.details)) return message;
	const details = withoutFolders(message.details);
	// The invert switch of a figure.
	if (message.role === "custom" && message.customType === "subagent-steer") delete details.ui;
	return { ...message, details } as LhMessage;
}

/** A message as it travels: no signature, no raw provider text, no folder, no bytes of pictures and no invert switch. */
export function wireMessage(message: LhMessage, images?: Map<string, ImageBytes>): LhMessage {
	const { received: _received, ...rest } = wireDetails(withoutSignatures(message)) as LhMessage & Json;
	const copy = detachImages(rest, images) as unknown as LhMessage;
	if (copy.role === "toolResult") {
		// The calls inside a tool can have the words of a provider, and no device shows them.
		const { nestedCalls: _nestedCalls, ...result } = cleanToolResult(copy);
		return result as LhMessage;
	}
	if (copy.role === "assistant") delete copy.rawStopReason;
	cleanStoredErrors({ messages: [copy] });
	return copy;
}

/**
 * A new message from another device. `toLlmMessages` uses the mark of a reply.
 * `needsContinuation` uses both marks: such a lesson never starts a paid turn by itself.
 */
export const asReceived = (message: LhMessage): LhMessage => (message.role === "assistant" || message.role === "toolResult" ? { ...message, received: true } : message);

/** The same text for two equal messages, on each device. */
export const contentOf = (message: LhMessage): string => canonicalJson(wireMessage(message));

/** The sizes of the messages in memory, as they travel. */
const sizes = new WeakMap<LhMessage, Size>();
/**
 * True when the messages of a lesson are in the limits. The parser, the merge
 * and the sender use this one rule, for the messages that they give, save or
 * send. Thus a lesson that a device saved or sent passes the parser of each
 * other device. The list has no summaries, because they do not travel.
 */
export function isLessonSize(messages: readonly LhMessage[], { items, bytes, values }: Required<Budget> = BUDGETS.lesson): boolean {
	const sum = { bytes: 0, values: 0 };
	for (const message of messages) {
		let size = sizes.get(message);
		if (!size) sizes.set(message, (size = sizeOf(wireMessage(message))));
		if (size.text > SYNC_LIMITS.textChars) return false;
		sum.bytes += size.bytes;
		sum.values += size.values;
	}
	return messages.length <= items && sum.bytes <= bytes && sum.values <= values;
}
