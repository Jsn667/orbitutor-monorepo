/**
 * Practice from plan steps (slice L2, docs/practice/PLAN.md 4.6): the start
 * of a practice session from steps of a lesson. It takes its stores as
 * arguments; it imports no adapter.
 *
 * The start makes the session record and its context marker only. The model
 * runs when the learner's first message arrives (the opening prompt), so a
 * practice that nobody opens costs no API money.
 */
import { chainsForSelection, formatChainLine } from "@orbitutor/core/chains";
import type { ChatSettings } from "@orbitutor/core/contracts";
import type { LhMessage } from "@orbitutor/core/native-messages";
import type { ChatStore, GraphStore } from "@orbitutor/core/ports";
import {
	newPracticeContextMessage,
	practiceTitle,
	stepExcerpt,
	stepPropositions,
	stepSpan,
	type PracticeSource,
	type PracticeStepContext,
} from "@orbitutor/core/practice-source";

export const PRACTICE_START_FAILED = "The practice could not start. Try again.";
export const LESSON_NOT_FOUND = "The lesson does not exist.";
export const STEP_NOT_IN_PLAN = "A step is no longer in the lesson plan. Open the plan again.";

export interface PracticeStartDeps {
	chatStore: ChatStore;
	graphStore: Pick<GraphStore, "readNodes" | "readChains">;
	/** The strong slot: the new session's model (the birth stamp). */
	strong: ChatSettings | undefined;
}

export interface PracticeStartResult {
	status: number;
	body: unknown;
}

/** The context of the session's steps, or an error answer. Reads only. */
function practiceContext(deps: PracticeStartDeps, source: PracticeSource): PracticeStartResult | { family: string; title: string; message: LhMessage } {
	const lesson = deps.chatStore.getChat(source.lessonChatId);
	if (!lesson || lesson.kind === "practice") return { status: 404, body: { error: LESSON_NOT_FOUND } };
	const nodes = new Map((lesson.tree?.nodes ?? []).map((node) => [node.id, node]));
	if (!lesson.tree || source.stepIds.some((id) => !nodes.has(id))) return { status: 409, body: { error: STEP_NOT_IN_PLAN } };
	// The ideas and the results of a copy have the id of its lesson (ADR 0005).
	const family = lesson.conflictOf ?? lesson.id;
	const graphNodes = deps.graphStore.readNodes();
	const steps: PracticeStepContext[] = source.stepIds.map((id) => {
		const node = nodes.get(id)!;
		const span = stepSpan(lesson.tree!, lesson.messages, id);
		const spanIds = new Set(span ? lesson.messages.slice(span.start, span.end).map((m) => m.id) : []);
		return {
			id,
			title: node.title,
			...(node.summary ? { summary: node.summary } : {}),
			excerpt: span ? stepExcerpt(lesson.messages, span) : "",
			propositions: stepPropositions(graphNodes, family, spanIds),
		};
	});
	const pickedIds = new Set(steps.flatMap((s) => s.propositions.map((p) => p.id)));
	const picked = graphNodes.filter((n) => pickedIds.has(n.id));
	const byId = Object.fromEntries(graphNodes.map((n) => [n.id, n]));
	const chains = picked.length > 0 ? chainsForSelection(picked, deps.graphStore.readChains()).map((c) => formatChainLine(c, byId)) : [];
	return {
		family,
		title: practiceTitle(lesson.title, steps.map((s) => s.title)),
		message: newPracticeContextMessage(lesson.title, steps, chains, source.maxProblems) as LhMessage,
	};
}

/**
 * Start a practice session from steps of a lesson: 200 `{id, title}`, 404
 * (no such lesson), 409 (a step is not in the plan) or 500 (the start
 * failed; no session stays). The caller checks the body and the model
 * access first.
 */
export function startStepPractice(deps: PracticeStartDeps, source: PracticeSource): PracticeStartResult {
	let context: ReturnType<typeof practiceContext>;
	try {
		context = practiceContext(deps, source);
	} catch (error) {
		console.error(`[practice] start from lesson ${source.lessonChatId} failed:`, error);
		return { status: 500, body: { error: PRACTICE_START_FAILED } };
	}
	if ("status" in context) return context;
	let id: string | undefined;
	try {
		const chat = deps.chatStore.createChat(context.title, "practice", { ...source, lessonChatId: context.family });
		id = chat.id;
		if (deps.strong?.model) deps.chatStore.saveSettings(chat.id, { model: { ...deps.strong.model }, thinkingLevel: deps.strong.thinkingLevel });
		deps.chatStore.saveMessages(chat.id, [context.message]);
		return { status: 200, body: { id: chat.id, title: chat.title } };
	} catch (error) {
		console.error(`[practice] start from lesson ${source.lessonChatId} failed:`, error);
		if (id) {
			try {
				deps.chatStore.deleteChat(id);
			} catch (cleanup) {
				console.error(`[practice] the half-made session ${id} could not be deleted:`, cleanup);
			}
		}
		return { status: 500, body: { error: PRACTICE_START_FAILED } };
	}
}
