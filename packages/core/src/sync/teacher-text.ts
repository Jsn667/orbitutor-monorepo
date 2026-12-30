/**
 * The row "Text for the teacher" (ADR 0005, section 9). The learner must see
 * each text of the other device that goes to the model. The app makes the text
 * again from what the screen shows. If the two texts are different, or if the
 * app cannot make it, the message gets a row with the full text.
 *
 * A new tool or a new custom type always gets the row, until a rule here says
 * that the screen shows all of it.
 */
import { expandCitationsForModel } from "../citations.ts";
import { CONCLUDE_ACK_TEXT, HANDOFF_TEXT, NEXT_PROBLEM_TEXT, SEND_TO_USER_ACK_TEXT, THINKING_LABEL, type SideChatMessage, type SideChatThread } from "../contracts/chat.ts";
import { buildAbortSteer, buildJobFailureSteer, buildSubagentSteer, isSubagentFailure, type JobKind, type JobResult, type SubagentResultMeta } from "../contracts/jobs.ts";
import { PROBE_DONE_ACK_TEXT } from "../contracts/probe.ts";
import {
	nativeAnswerContent,
	newGraphContextMessage,
	PRACTICE_CONCLUDE_TOOL,
	SEND_TO_USER_TOOL,
	type GraphContextPick,
	type LhMarkerMessage,
	type LhMessage,
} from "../native-messages.ts";
import { QUESTION_TOOLS } from "../pending.ts";
import { gradeForOutcome } from "../practice-ledger.ts";
import { compactAnswerForModel, type QuestionAnswerData } from "../question-core.ts";
import { oneLine } from "../quoted-text.ts";
import { SIDE_UPDATE_KINDS, SIDE_UPDATE_STATES, sideUpdateText } from "../side-update-text.ts";
import { canonicalJson } from "./hash.ts";
import { isIdeaId } from "./ids.ts";
import type { SyncVersion } from "./types.ts";

/** One row. It belongs to a message or to a side chat. */
export interface TeacherText {
	messageId?: string;
	threadId?: string;
	/** The full text that the model reads. */
	text: string;
}

/** The rows of a lesson. The app shows the ones of the messages that another device sent. */
export function teacherTexts({ messages, sideChats }: Pick<SyncVersion, "messages" | "sideChats">): TeacherText[] {
	const threads = new Map(sideChats.map((thread) => [thread.id, thread]));
	const rows: TeacherText[] = messages.flatMap((message) => hiddenTexts(message, threads).map((text) => ({ messageId: message.id, text })));
	for (const { id, contextSnapshot } of sideChats)
		if (contextSnapshot?.length) rows.push({ threadId: id, text: contextSnapshot.map((m) => [...(m.quotes ?? []), m.text].join("\n")).join("\n\n") });
	return rows;
}

function hiddenTexts(message: LhMessage, threads: ReadonlyMap<string, SideChatThread>): string[] {
	switch (message.role) {
		case "assistant":
			return message.content.flatMap((block) => {
				if (block.type === "toolCall") return showsInput(block.name, block.arguments) && block.argumentsError === undefined ? [] : [`${block.name} ${JSON.stringify(block.arguments, null, 2)}${block.argumentsError ? `\n${block.argumentsError}` : ""}`];
				return block.type === "thinking" && block.redacted ? [block.thinking] : [];
			});
		case "toolResult":
			return safely(() => showsResult(message)) ? [] : [textOf(message.content)];
		case "custom":
			return safely(() => showsCustom(message, threads)) ? [] : [message.content];
		case "user": {
			// The screen shows each text of the learner, but a citation is only a short chip there.
			const text = typeof message.content === "string" ? message.content : textOf(message.content);
			const full = expandCitationsForModel(text);
			return full === text ? [] : [full];
		}
		default:
			return []; // no other role comes in
	}
}
/** A strange record can stop a rule. Then the row shows. */
function safely(rule: () => boolean): boolean {
	try {
		return rule();
	} catch {
		return false;
	}
}

type Blocks = Extract<LhMessage, { role: "toolResult" }>["content"];
const textOf = (content: Blocks): string => content.map((block) => (block.type === "text" ? block.text : "[picture]")).join("\n");
const isOnly = (content: Blocks, text: string): boolean => content.length === 1 && content[0]!.type === "text" && content[0]!.text === text;

/** True when the value has only these fields, and each one is good. */
function hasOnly(value: unknown, shape: Record<string, (field: unknown) => boolean>): boolean {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	return Object.entries(value).every(([name, field]) => Object.hasOwn(shape, name) && (field === undefined || shape[name]!(field)));
}
const isText = (value: unknown) => typeof value === "string";

// ─── Tools ───────────────────────────────────────────────────────────────────

/** Their card shows the full input and the full result. */
const OPEN_CARDS: ReadonlySet<string> = new Set(["read", "ls", "find", "grep", "list_sessions", "list_propositions"]);
/** The result is always the same sentence of the app. */
const FIXED_RESULTS: ReadonlyMap<string, string> = new Map([
	[SEND_TO_USER_TOOL, SEND_TO_USER_ACK_TEXT],
	[PRACTICE_CONCLUDE_TOOL, CONCLUDE_ACK_TEXT],
	["probe_done", PROBE_DONE_ACK_TEXT],
]);
/** The tools whose screen shows each part of a correct input. */
const SHOWN_INPUTS: ReadonlyMap<string, (input: unknown) => boolean> = new Map([
	[SEND_TO_USER_TOOL, (input: unknown) => hasOnly(input, { message: isText })],
	[
		PRACTICE_CONCLUDE_TOOL,
		(input: unknown) =>
			hasOnly(input, {
				outcome: (value) => value === "dismissed" || gradeForOutcome(String(value)) !== null,
				verdict: isText,
				rung: isText,
				missClass: isText,
				retest: (value) => typeof value === "boolean",
				solutionReveal: isText,
			}),
	],
	[
		"probe_done",
		(input: unknown) => {
			const isStrand = (strand: unknown) => hasOnly(strand, { strand: isText, assessment: isText });
			const strands = (value: unknown) => Array.isArray(value) && value.length > 0 && value.every(isStrand);
			return hasOnly(input, { assessment: (value) => hasOnly(value, { strands, summary: isText }) && Object.hasOwn(value as object, "strands") });
		},
	],
]);
const showsInput = (tool: string, input: unknown): boolean => OPEN_CARDS.has(tool) || (SHOWN_INPUTS.get(tool)?.(input) ?? false);

function showsResult({ toolName, content, details, isError }: Extract<LhMessage, { role: "toolResult" }>): boolean {
	if (OPEN_CARDS.has(toolName)) return isError ? content.length === 1 && content[0]!.type === "text" : typeof details === "string" && isOnly(content, details);
	if (isError) return false;
	const fixed = FIXED_RESULTS.get(toolName);
	if (fixed !== undefined) return isOnly(content, fixed);
	return (QUESTION_TOOLS as readonly string[]).includes(toolName) && showsAnswer(content, details as unknown as QuestionAnswerData);
}

/** The card of a question shows the options, the texts and the confidence of the answer. */
function showsAnswer(content: Blocks, answer: QuestionAnswerData): boolean {
	const texts = [answer.text, answer.other, answer.thinking ?? answer.note, answer.readingThinking];
	// A citation in the text gives the model a quote that the screen does not show in full.
	if (texts.some((value) => value !== undefined && (typeof value !== "string" || expandCitationsForModel(value) !== value))) return false;
	if (!["quiz", "ask", "explain"].includes(answer.kind)) return false;
	if (answer.confidence !== undefined && typeof answer.confidence !== "number") return false;
	if (answer.correct !== undefined && typeof answer.correct !== "boolean") return false;
	const labels = new Map((answer.options ?? []).map((option) => [option.index, option.label]));
	if ((answer.answers ?? []).some(({ index, label }) => !labels.has(index) || labels.get(index) !== label)) return false;
	if (answer.optionOrder && !Object.entries(answer.optionOrder).every(([letter, place]) => /^[A-Z]$/.test(letter) && Number.isInteger(place))) return false;
	return canonicalJson(content) === canonicalJson(nativeAnswerContent(JSON.stringify(compactAnswerForModel(answer)), answer.images));
}

// ─── Custom messages ─────────────────────────────────────────────────────────

function showsCustom({ customType, content, details }: LhMarkerMessage, threads: ReadonlyMap<string, SideChatThread>): boolean {
	switch (customType) {
		case "probe-handoff":
			return content === HANDOFF_TEXT;
		case "practice-next":
			return content === NEXT_PROBLEM_TEXT;
		case "plan-block": // never goes to the model
			return true;
		case "problem-dismissed":
		case "compaction": // the own summary of this device has its own card
			return customType === "compaction" || content === "";
		case "practice-thinking": {
			const { text } = details as { text: string };
			return content === `${THINKING_LABEL}:\n${text}` && expandCitationsForModel(text) === text;
		}
		case "graph-context":
			return showsPicks(content, details as { propositions: GraphContextPick[]; chains: string[]; steps?: unknown });
		case "side-question":
			return content === "" || showsSideUpdate(content, details as { threadId: string; updates?: SideChatMessage[] }, threads);
		case "subagent-steer":
			return showsJobResult(content, details as SubagentResultMeta & { result: JobResult });
		case "subagent-abort": {
			const { jobId: id, kind, toolCallId, failure } = details as SubagentResultMeta;
			const job = { id, kind, toolCallId };
			return content === (failure === undefined ? buildAbortSteer(job) : buildJobFailureSteer(job, failure)).content;
		}
		default: // "side-question-told", "plugin-problem-submission" and a type of a newer app
			return false;
	}
}

/** The card shows the names, the statements and the chains. It does not show an id, so an id can have no words. */
function showsPicks(content: string, { propositions, chains, steps }: { propositions: GraphContextPick[]; chains: string[]; steps?: unknown }): boolean {
	if (steps !== undefined || !propositions.every((pick) => isIdeaId(pick.id))) return false;
	return content === newGraphContextMessage(propositions, chains).content || content === oldPicksText(propositions, chains);
}
/** The text of the apps before the names were in quotes. Null: a name in it can look like a line of the app. */
function oldPicksText(picks: readonly GraphContextPick[], chains: readonly string[]): string | null {
	if ([...picks.flatMap((pick) => [pick.name, pick.statement]), ...chains].some((text) => oneLine(text) !== text)) return null;
	return [
		"[Session context] — picked from the learner's knowledge map when starting this session:",
		"",
		"Propositions (id — name: statement; the problem tool's target field uses these ids):",
		...picks.map((pick) => `- [${pick.id}] ${pick.name}: ${pick.statement}`),
		...(chains.length > 0 ? ["", "Reasoning chains among them (premises → conclusion):", ...chains.map((chain) => `- ${chain}`)] : []),
	].join("\n");
}

/** The transcript shows no update. The learner sees its text only in the saved side chat. */
function showsSideUpdate(content: string, { threadId, updates }: { threadId: string; updates?: SideChatMessage[] }, threads: ReadonlyMap<string, SideChatThread>): boolean {
	if (updates?.length !== 1) return false;
	const { id, role, text, quotes = [] } = updates[0]!;
	const saved = threads.get(threadId)?.messages.find((message) => message.id === id);
	if (!saved || saved.role !== role || !saved.text.includes(text) || expandCitationsForModel(content) !== content) return false;
	if (quotes.some((quote) => !saved.quotes?.includes(quote))) return false;
	return SIDE_UPDATE_KINDS.some((kind) => Object.values(SIDE_UPDATE_STATES).some((state) => [quotes, []].some((shown) => content === sideUpdateText({ threadId, role, text, quotes: shown, kind, state }))));
}

function showsJobResult(content: string, { jobId, kind, toolCallId, result }: SubagentResultMeta & { result: JobResult }): boolean {
	const cards: ReadonlyMap<JobKind, () => boolean> = new Map([
		["research", () => true],
		// The card of a good result does not show the path, which is in the text.
		["pdf", () => isSubagentFailure("pdf", result)],
		// These cards do not show the notes.
		["demo", () => (result as { notes?: unknown }).notes === undefined],
		["visual", () => (result as { notes?: unknown }).notes === undefined],
	]);
	return (cards.get(kind)?.() ?? false) && content === buildSubagentSteer({ id: jobId, kind, toolCallId }, result).content;
}
