import { savedAbortText, savedErrorText } from "./provider-error-text.ts";

/** An assistant message as pi-ai makes it. `diagnostics` has the provider's raw
 *  error, and no code of the app reads it. */
interface FailedMessage { stopReason?: unknown; errorMessage?: unknown; diagnostics?: unknown }

/** Older app versions saved the provider's own words. The stores call these
 *  functions on each record that they read, so the next write saves it clean.
 *  They change the given record. */
export function cleanMessageErrors(message: FailedMessage, rule: (text: string) => string = savedErrorText): void {
	if (typeof message.errorMessage === "string") message.errorMessage = (message.stopReason === "aborted" ? savedAbortText : rule)(message.errorMessage);
	delete message.diagnostics;
}

/** The app's own words before the reason, for example "PDF failed: the reader crashed — ". */
const OWN_WORDS = /^(?:(?:Research|PDF) failed: |FAILED: )?(?:[a-z][\w' ]{0,60} (?:crashed|failed) — )?/;
const FAILED_RESULT = /^(?:(?:Research|PDF) failed|FAILED): /;
const cleanText = (text: string) => {
	const own = OWN_WORDS.exec(text)![0];
	return own + savedErrorText(text.slice(own.length));
};

type Change = readonly [before: string, after: string];
type StoredMessage = FailedMessage & { role?: unknown; details?: unknown };

interface StoredRecord {
	messages?: unknown;
	sideChats?: unknown;
	/** A text (job, plugin agent) or an object with a message (plugin task). */
	error?: unknown;
	result?: unknown;
}

/** For a lesson, a job, a plugin agent or a plugin task. */
export function cleanStoredErrors<T extends StoredRecord>(record: T): T {
	for (const message of objects<StoredMessage>(record.messages)) {
		if (message.role === "assistant") cleanMessageErrors(message);
		else if (message.role === "custom") cleanSteer(message);
	}
	for (const thread of objects<{ messages?: unknown; contextSnapshot?: unknown }>(record.sideChats)) {
		for (const message of [...objects<object>(thread.messages), ...objects<object>(thread.contextSnapshot)]) cleanFields(message, ["error"], cleanText);
	}
	if (typeof record.error === "string") record.error = cleanText(record.error);
	else cleanFields(record.error, ["message"], cleanText);
	cleanResult(record.result);
	return record;
}

/** The message that gives the result of a job to the teacher. It repeats the
 *  reason of a failure in its text. */
function cleanSteer(message: StoredMessage): void {
	const changes = cleanResult((message.details as { result?: unknown } | null | undefined)?.result);
	changes.push(...cleanFields(message.details, ["failure"], cleanText));
	cleanFields(message, ["content"], (text) => replaceAll(text, changes));
}

/** The result of a job. A good result keeps its text: only a failure starts
 *  with the words of FAILED_RESULT, or has an outcome with an error. */
function cleanResult(result: unknown): Change[] {
	const changes = cleanFields(result, ["brief", "notes"], (text) => (FAILED_RESULT.test(text) ? cleanText(text) : text));
	const { outcome } = (result ?? {}) as { outcome?: { error?: unknown } | null };
	changes.push(...cleanFields(outcome?.error, ["message"], cleanText));
	cleanFields(result, ["text"], (text) => replaceAll(text, changes));
	return changes;
}

/** An id or a hash is not an error text, and other records use it. */
const ID_FIELD = /^(?:ids?|sha256)$|I[dD]s?$|_ids?$/;
/** The fields that tell why something failed, also in a good result. `cleanText` changes only the words of a provider. */
const FAILURE_FIELD = /^(?:error|errorMessage|failure|message)$/;
/** All texts of a failure. In a good value, only the parts that say that something failed. */
function withoutRawErrors(value: unknown, isFailure: boolean): unknown {
	if (typeof value === "string") return isFailure || FAILED_RESULT.test(value) ? cleanText(value) : value;
	if (Array.isArray(value)) return value.map((item) => withoutRawErrors(item, isFailure));
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, ID_FIELD.test(field) ? item : withoutRawErrors(item, isFailure || FAILURE_FIELD.test(field))]));
}
/** The result of a tool, for another device. An old one can have the provider's own words in its text and its details. It gives a copy. */
export function cleanToolResult<T extends { isError: boolean; content: readonly { type: string }[]; details?: unknown }>(message: T): T {
	const clean = (value: unknown) => withoutRawErrors(value, message.isError);
	return {
		...message,
		content: message.content.map((block) => ("text" in block ? { ...block, text: clean(block.text) } : block)),
		...(message.details === undefined ? {} : { details: clean(message.details) }),
	};
}

/** The objects of a stored list. A broken record must not stop the read. */
function objects<T extends object>(list: unknown): T[] {
	return Array.isArray(list) ? list.filter((item): item is T => typeof item === "object" && item !== null) : [];
}

/** Returns the texts that changed. */
function cleanFields(value: unknown, fields: readonly string[], rule: (text: string) => string): Change[] {
	if (typeof value !== "object" || value === null) return [];
	const record = value as Record<string, unknown>;
	const changes: Change[] = [];
	for (const field of fields) {
		const before = record[field];
		if (typeof before !== "string") continue;
		const after = rule(before);
		if (after === before) continue;
		record[field] = after;
		changes.push([before, after]);
	}
	return changes;
}

const replaceAll = (text: string, changes: readonly Change[]) => changes.reduce((result, [before, after]) => result.split(before).join(after), text);
