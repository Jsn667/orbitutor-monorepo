/**
 * The exact shapes of a message that arrives (ADR 0005, section 9): the role,
 * the custom type, the fields, the ids and the times. `parse.ts` uses it.
 *
 * A record from an older app version must pass. Thus the content of `details`
 * has only the checks that the screens need, and `teacher-text.ts` shows each
 * text that the screens do not show.
 */
import type { LhMarkerMessage } from "../native-messages.ts";
import { byField, fields, flag, idForm, isObject, json, list, number, object, oneOf, refuse, shortText, text, time, type Check } from "./checks.ts";
import { isImageId, isMessageId } from "./ids.ts";
import { IMAGE_TYPES } from "./images.ts";

const name = shortText(512);
const messageId = idForm(isMessageId);
const jobKind = oneOf("research", "demo", "visual", "pdf", "plugin");

const occurrence = fields({ messageId, contentIndex: number, toolCallId: name, toolName: name });
/** The fields of the app on each message. */
const everyMessage = {
	id: messageId,
	role: text,
	"timestamp?": time,
	"madeOn?": oneOf("phone"),
	"cliContextWindow?": number,
	"lhQuestions?": object,
	"lhQuestionOccurrence?": occurrence,
};

const cost = fields({ input: number, output: number, cacheRead: number, cacheWrite: number, total: number, "totalFromProvider?": flag });
const usage = fields({ input: number, output: number, cacheRead: number, cacheWrite: number, "cacheWrite1h?": number, "reasoning?": number, totalTokens: number, cost });

const textBlock = fields({ type: text, text, "textSignature?": text });
/** A picture travels with its SHA-256. A picture that is not available has no data. */
const image: Check = (value) => {
	fields({ type: text, mimeType: oneOf(...IMAGE_TYPES), "sha256?": idForm(isImageId), "data?": oneOf("") })(value);
	if (isObject(value) && value.sha256 === undefined && value.data === undefined) refuse("shape");
};
const thinking = fields({ type: text, thinking: text, "thinkingSignature?": text, "redacted?": flag });
const toolCall = fields({ type: text, id: name, name, arguments: object, "thoughtSignature?": text, "namespace?": name, "argumentsError?": text });
const said = byField("type", new Map([["text", textBlock], ["image", image]]), "shape");
const replied = byField("type", new Map([["text", textBlock], ["thinking", thinking], ["toolCall", toolCall]]), "shape");

const userContent: Check = (value) => (typeof value === "string" ? undefined : list(said)(value));

const user = fields({ ...everyMessage, content: userContent });
const assistant = fields({
	...everyMessage,
	content: list(replied),
	api: name,
	provider: name,
	model: name,
	usage,
	stopReason: oneOf("pending", "stop", "length", "toolUse", "error", "aborted", "deferred"),
	"responseModel?": name,
	"responseId?": text,
	"providerThinkingLevel?": name,
	"thinkingLevel?": name,
	"diagnostics?": list(json),
	"deferred?": object,
	"errorMessage?": text,
	"rawStopReason?": text,
	"endTurn?": flag,
	"durationMs?": number,
});
const toolResult = fields({
	...everyMessage,
	toolCallId: name,
	toolName: name,
	content: list(said),
	"details?": json,
	isError: flag,
	"usage?": usage,
	"nestedCalls?": object,
	"durationMs?": number,
});

/** The fields that a screen reads. Other fields can be there, from another app version. */
const details = (shape: Record<string, Check>) => fields(shape, "allow");
const pick = details({ id: name, name: text, statement: text });
const jobDetails = { jobId: name, kind: jobKind, toolCallId: name };
const sideMessages = list(details({ id: messageId, role: oneOf("user", "assistant"), text }));

/** The fixed list of the custom types. A summary (`compaction`) never travels, see `parse.ts`. */
export const CUSTOM_DETAILS: Record<Exclude<LhMarkerMessage["customType"], "compaction">, Check> = {
	"graph-context": details({ propositions: list(pick), chains: list(text), "steps?": list(details({ id: name, title: text })) }),
	"probe-handoff": details({}),
	"subagent-steer": details({ ...jobDetails, result: object }),
	"subagent-abort": details({ ...jobDetails, "aborted?": oneOf(true), "failure?": text }),
	"plan-block": details({ planCallId: name, block: object }),
	"practice-thinking": details({ problemCallId: name, text, "images?": list(image) }),
	"plugin-problem-submission": object,
	"practice-next": object,
	"problem-dismissed": details({ problemCallId: name }),
	"side-question": details({ threadId: messageId, "updates?": sideMessages, "snapshot?": sideMessages }),
	"side-question-told": json,
};
const customMessage = (detail: Check) => fields({ ...everyMessage, customType: text, content: text, display: flag, details: detail });
const custom = byField("customType", new Map(Object.entries(CUSTOM_DETAILS).map(([type, detail]) => [type, customMessage(detail)])), "custom-type");

/** Refuses each message that the apps do not make. The role `system` would replace the prompt of the teacher. */
export const checkMessage: Check = byField("role", new Map([["user", user], ["assistant", assistant], ["toolResult", toolResult], ["custom", custom]]), "role");
