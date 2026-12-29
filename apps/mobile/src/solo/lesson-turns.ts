/**
 * Lessons on this phone (issue 12): one learner input becomes one turn of the
 * desktop's prober or teacher, saved in the phone's store. The rules are those
 * of the desktop (fork src/server/chat-handler.ts):
 * - A refusal comes before anything is saved.
 * - The input is saved before the turn starts.
 * - One turn at a time for each session.
 * - When the probe ends, the teacher starts by itself.
 * - A lesson updates the knowledge graph after a turn. Practice does not.
 * - A long session gets a summary between turns.
 */
import {
	collectToolCallIds,
	composeInstructions,
	createExtractionPipeline,
	createPhonePracticeAgent,
	createProberAgent,
	createTeacherAgent,
	effectiveThresholdTokens,
	ensureCompacted,
	kickCompaction,
	persistTurn,
	PHONE_TOOLS_OFF,
	providerStreamError,
	runPiTurn,
	triggerExtraction,
	TurnPersistenceError,
	chatGPTStreamError,
	type LessonAgent,
	type PiEngine,
	type PiTurnHandle,
} from "lh-solo-engine";

import {
	assertNativeSubmissionTarget,
	buildProbeHandoffSteer,
	dismissAppends,
	ChatInputError,
	emit,
	graphToolsEnabled,
	hasProbeDone,
	hasUnresolvedQuestion,
	inputAppends,
	needsContinuation,
	newMessageId,
	newUserSteer,
	resolveSettings,
	retryDrops,
	steerDelivered,
	type CallUsage,
	type ChatInput,
	type ChatRecord,
	type DismissInput,
	type LhMessage,
} from "@/lib/shared";
import type { LocalStore } from "@/store/local-store";

import { createAssistants, type AssistantsOptions } from "./assistants";
import { SoloRefusal, type SoloCode } from "./solo-refusal";

export { SoloRefusal, type SoloCode };

/** The same session already has a turn. */
export class TurnRunningError extends Error {}

/** The saved text of a reply that stopped with the app. */
export const REPLY_STOPPED = "The reply stopped before it was complete.";

type TurnInput = ChatInput | { type: "steers"; steers: LhMessage[] };

export interface LessonTurnsDeps {
	store: Pick<LocalStore, "chats" | "graph" | "jobs" | "settings">;
	/** The model for a session. Throws a SoloRefusal. */
	openEngine(record: ChatRecord): Promise<PiEngine>;
	/** The Cheap model, for the graph updates. Null: they use the model of the lesson. */
	openCheapEngine?(): Promise<PiEngine | null>;
	/** Research, demos and figures. Without it, they have no model. */
	assistants?: AssistantsOptions;
	now?: () => string;
	/** How often a live reply updates the screen. Default: the engine's 100 ms. */
	updateFlushMs?: number;
	/** In place of the saved settings: new text that starts a graph update, and context that starts a summary, in tokens. */
	limits?: { graph: number; context: number };
}

/** Messages of the learner (or of the app for them) that a reply must follow. */
const NEEDS_REPLY = [
	"probe-handoff",
	"practice-thinking",
	"practice-next",
	"subagent-steer",
	"subagent-abort",
];
const NO_ASSISTANTS: AssistantsOptions = {
	openEngine: () => Promise.reject(new SoloRefusal("noModel")),
	search: async () => null,
};

export type LessonTurns = ReturnType<typeof createLessonTurns>;

export function createLessonTurns(deps: LessonTurnsDeps) {
	const { chats, graph, jobs } = deps.store;
	const stores = { chatStore: chats, graphStore: graph };
	const settings = () => resolveSettings(deps.store.settings.readSettings());
	const now = deps.now ?? (() => new Date().toISOString());
	const live = new Map<string, { agent: LessonAgent; engine: PiEngine; handle?: PiTurnHandle }>();
	/** The model of the graph updates, from the newest turn. */
	let newest: PiEngine | undefined;
	const extraction = createExtractionPipeline({ ...stores, engineFor: () => newest });
	const failures = new Map<string, string>();
	/** Messages that the learner sent during a turn and that no turn took yet. */
	const waiting = new Map<string, LhMessage[]>();
	const dismissals = new Map<string, DismissInput>();
	/** The probe ended: the teacher starts after this turn. */
	const handoffs = new Map<string, LhMessage>();
	/** Sessions that this app run already checked for a reply that stopped. */
	const checked = new Set<string>();

	const assistants = createAssistants(deps.store, deps.assistants ?? NO_ASSISTANTS, {
		running: (id) => live.has(id),
		record: get,
		steer: (id, message) => live.get(id)?.agent.steer(message),
		run: (id, steers) => run(id, { type: "steers", steers }),
	});

	function save(id: string, messages: LhMessage[]) {
		try {
			chats.saveMessages(id, messages);
		} catch (error) {
			throw new SoloRefusal("save", error);
		}
	}

	function appendsFor(record: ChatRecord, input: TurnInput): LhMessage[] {
		return input.type === "steers"
			? input.steers.filter((s) => !steerDelivered(record.messages, s.id))
			: inputAppends(record, input);
	}

	/** Puts a failed reply at the end of the session, so the learner can try again. */
	function saveFailedReply(id: string, messages: LhMessage[]) {
		const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
		const reply = {
			id: newMessageId(),
			role: "assistant",
			api: "openai-responses",
			provider: "chatgpt",
			model: chats.getChat(id)?.settings?.model?.id ?? "unknown",
			content: [],
			stopReason: "error",
			errorMessage: REPLY_STOPPED,
			timestamp: Date.now(),
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: zero },
		} as unknown as LhMessage;
		save(id, [...messages, reply]);
	}

	/**
	 * A turn that stopped with the app leaves an input with no reply. No turn
	 * starts by itself: the session shows the failure and Try again.
	 */
	function repair(id: string) {
		const record = chats.getChat(id);
		if (!record || live.has(id)) return;
		const { messages } = record;
		const handoff = buildProbeHandoffSteer(id, record.conflictOf);
		if (hasProbeDone(messages) && !steerDelivered(messages, handoff.id))
			return saveFailedReply(id, [...messages, handoff]);
		const last = messages.findLast(
			(m) => m.role !== "custom" || !["plan-block", "compaction"].includes(m.customType),
		);
		const unanswered =
			last?.role === "user" || (last?.role === "custom" && NEEDS_REPLY.includes(last.customType));
		if (unanswered || needsContinuation(messages)) saveFailedReply(id, messages);
	}

	function get(id: string): ChatRecord | null {
		if (!checked.has(id)) {
			checked.add(id);
			repair(id);
		}
		return chats.getChat(id);
	}

	function applyDismissal(id: string) {
		const input = dismissals.get(id);
		dismissals.delete(id);
		const record = input && chats.getChat(id);
		if (!record) return;
		try {
			chats.saveMessages(id, [...record.messages, ...dismissAppends(record, input)]);
			emit("record-changed", { chatId: id });
		} catch (error) {
			// The question never came: there is nothing to dismiss.
			if (!(error instanceof ChatInputError)) throw error;
		}
	}

	function summaryOf(record: ChatRecord, engine: PiEngine) {
		const practice = record.kind === "practice";
		const { provider, id, contextWindow } = engine.model;
		return {
			chatStore: chats,
			engine,
			canStart: () => !live.has(record.id),
			modelId: `${provider}:${id}`,
			kind: practice ? "practice" : hasProbeDone(record.messages) ? "teach" : "probe",
			thresholdTokens: effectiveThresholdTokens(
				deps.limits?.context ?? settings().compaction.thresholdTokens,
				contextWindow,
			),
			systemPromptTokens: Math.ceil(
				composeInstructions(practice ? "practice" : "teacher").length / 4,
			),
		} as const;
	}

	/** The turn ended and its record is saved (or could not be saved). `done`: with a complete reply. */
	function end(id: string, done: boolean) {
		const engine = live.get(id)?.engine;
		try {
			applyDismissal(id);
		} catch (error) {
			console.warn("lesson: the dismissal was not saved", error);
		}
		live.delete(id);
		const saved = new Set(chats.getChat(id)?.messages.map((m) => m.id));
		const left = (waiting.get(id) ?? []).filter((m) => !saved.has(m.id));
		if (left.length > 0) waiting.set(id, left);
		else waiting.delete(id);
		emit("turn-settled", { chatId: id });
		assistants.turnEnded(id, done);
		// The summary starts now, while the learner reads.
		kickCompaction(() => {
			const record = chats.getChat(id);
			return record && engine ? summaryOf(record, engine) : null;
		}, id);
		const steer = handoffs.get(id);
		handoffs.delete(id);
		if (steer && hasProbeDone(chats.getChat(id)?.messages ?? []))
			run(id, { type: "steers", steers: [steer] }).catch((error: unknown) => {
				console.warn("lesson: the teacher did not start", error);
				if (error instanceof SoloRefusal) failures.set(id, error.message);
				repair(id);
				emit("record-changed", { chatId: id });
			});
	}

	function start(record: ChatRecord, input: TurnInput, engine: PiEngine, cheap: PiEngine | null) {
		const { id } = record;
		const drops = input.type === "retry" ? retryDrops(record.messages) : null;
		const appends = appendsFor(record, input);
		const merged = [...record.messages, ...appends];
		// An answer that leaves another question open starts no turn yet.
		const open = input.type === "answer" && hasUnresolvedQuestion(merged);
		// The learner was faster: their turn took the results, or it asked a question.
		if (input.type === "steers" && (appends.length === 0 || hasUnresolvedQuestion(merged))) return;
		if (!open && live.has(id)) throw new TurnRunningError();
		if (appends.length > 0) save(id, merged);
		if (open) return emit("record-changed", { chatId: id });
		const { provider, id: modelId } = engine.model;
		const effective = settings();
		// With no Strong model, the session keeps the model that it starts with.
		if (!record.settings?.model && !effective.models.strong)
			chats.saveSettings(id, { ...record.settings, model: { provider, id: modelId } });

		// The failed replies stay in the record. Only the agent does not see them.
		const messages = drops ? merged.filter((m) => !drops.has(m.id)) : merged;
		const steps: CallUsage[] = [];
		const context = { chatId: id, chatStore: chats, jobStore: jobs, spawn: assistants.spawn };
		const options = {
			engine,
			messages,
			chatId: id,
			toolToggles: { ...effective.agent.tools, ...PHONE_TOOLS_OFF },
			onUsage: (u: Parameters<Parameters<typeof createTeacherAgent>[1]["onUsage"]>[0]) =>
				void steps.push({
					inputTokens: u.input,
					outputTokens: u.output,
					cacheReadTokens: u.cacheRead,
					cacheWriteTokens: u.cacheWrite,
					cacheWrite1hTokens: u.cacheWrite1h ?? 0,
					reasoningTokens: u.reasoning ?? 0,
				}),
		};
		const practice = record.kind === "practice";
		const graphTools = graphToolsEnabled(effective);
		const agent = practice
			? createPhonePracticeAgent(
					{
						chatId: id,
						chatStore: chats,
						graphNodes: () => graph.readNodes(),
						...(graphTools ? { graph: stores } : {}),
						jobs: context,
					},
					options,
				)
			: hasProbeDone(messages)
				? createTeacherAgent(context, options)
				: createProberAgent(
						{
							...context,
							...(graphTools ? { graphStore: graph } : {}),
							deliver: (steer) => void handoffs.set(id, steer),
						},
						options,
					);
		const turn: { agent: LessonAgent; engine: PiEngine; handle?: PiTurnHandle } = { agent, engine };
		live.set(id, turn);
		newest = cheap ?? engine;
		failures.delete(id);
		for (const message of waiting.get(id) ?? []) agent.steer(message);
		assistants.turnStarted(id);
		const turnId = crypto.randomUUID();
		const errorText = (error: unknown) =>
			error instanceof TurnPersistenceError ? error.message : REPLY_STOPPED;
		try {
			turn.handle = runPiTurn({
				agent,
				usedToolCallIds: new Set(collectToolCallIds(merged)),
				updateFlushMs: deps.updateFlushMs,
				onError: (error) =>
					(provider === "chatgpt" ? chatGPTStreamError : providerStreamError)(String(error)),
				onSettleError: errorText,
				onSettleFailure: (error, reported) => {
					failures.set(id, reported ?? errorText(error));
					end(id, false);
				},
				onFinish: (all, aborted) => {
					const added = persistTurn(chats, id, messages.length, all, aborted);
					const reply = added.find((m) => m.role === "assistant");
					if (reply && steps.length > 0)
						chats.appendTurnUsage(id, {
							id: turnId,
							messageId: reply.id,
							at: now(),
							model: `${engine.model.provider}:${engine.model.id}`,
							steps,
						});
					if (!practice && effective.graph.enabled)
						triggerExtraction(
							stores,
							extraction,
							id,
							deps.limits?.graph ?? effective.graph.extractionChunkTokens,
						);
					end(id, !aborted);
				},
			});
		} catch (error) {
			live.delete(id);
			throw error;
		}
		emit("turn-started", { chatId: id });
	}

	/** Starts a turn. Throws ChatInputError, TurnRunningError or SoloRefusal. */
	async function run(id: string, input: TurnInput): Promise<void> {
		const before = get(id);
		if (!before) throw new ChatInputError("Unknown chat");
		// The input must fit the record before the phone asks for a model.
		if (input.type !== "steers") assertNativeSubmissionTarget(before.messages, input);
		if (input.type === "retry") retryDrops(before.messages);
		else appendsFor(before, input);
		const engine = await deps.openEngine(before);
		const cheap = (await deps.openCheapEngine?.()) ?? null;
		await ensureCompacted(
			{
				...summaryOf(before, engine),
				projectMessages(current) {
					try {
						return [...current.messages, ...appendsFor(current, input)];
					} catch {
						return current.messages; // the checks below refuse this input
					}
				},
			},
			id,
		);
		const record = chats.getChat(id);
		if (!record) throw new ChatInputError("Unknown chat");
		start(record, input, engine, cheap);
	}

	return {
		get,
		run,
		assistants,
		running: (id: string) => live.has(id),
		failure: (id: string) => failures.get(id),
		/** The live turn's events, or null when no turn runs. */
		events: (id: string) => live.get(id)?.handle?.subscribe() ?? null,
		abort(id: string): boolean {
			const handle = live.get(id)?.handle;
			handle?.abort();
			return handle !== undefined;
		},
		/** A message during a turn. False when no turn runs. */
		steer(id: string, text: string, steerId: string): boolean {
			const turn = live.get(id);
			if (!turn) return false;
			const message = newUserSteer(text, steerId);
			waiting.set(id, [...(waiting.get(id) ?? []), message]);
			turn.agent.steer(message);
			return true;
		},
		/** True when the dismissal waits for the end of the turn. */
		dismiss(id: string, input: DismissInput): boolean {
			if (live.has(id)) {
				dismissals.set(id, input);
				return true;
			}
			const record = chats.getChat(id);
			if (!record) throw new ChatInputError("Unknown chat");
			save(id, [...record.messages, ...dismissAppends(record, input)]);
			emit("record-changed", { chatId: id });
			return false;
		},
	};
}
