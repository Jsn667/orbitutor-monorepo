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
import { phoneChats } from "./phone-chats";
import { createPhonePractice } from "./phone-practice";
import { shownGraph } from "./shown-graph";
import { SoloRefusal, type SoloCode } from "./solo-refusal";
import { createWaitingInputs } from "./waiting-inputs";

export { SoloRefusal, type SoloCode };

/** The same session already has a turn. */
export class TurnRunningError extends Error {}

/** The saved text of a reply that stopped with the app. */
export const REPLY_STOPPED = "The reply stopped before it was complete.";

type TurnInput = ChatInput | { type: "steers"; steers: LhMessage[] };

export interface LessonTurnsDeps {
	store: Pick<LocalStore, "chats" | "db" | "graph" | "jobs" | "settings" | "sync">;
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

/** The last message that is not an entry of the app for the screen or for the model. */
const lastSaid = (messages: readonly LhMessage[]) =>
	messages.findLast(
		(m) => m.role !== "custom" || !["plan-block", "compaction"].includes(m.customType),
	);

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
	const { graph, jobs } = deps.store;
	/** What the models read. The graph updates write to `graph`, which has all lines. */
	const shown = shownGraph(deps.store);
	const practiceResults = createPhonePractice(deps.store);
	const chats = phoneChats(deps.store.chats);
	const stores = { chatStore: chats, graphStore: graph };
	const settings = () => resolveSettings(deps.store.settings.readSettings());
	const now = deps.now ?? (() => new Date().toISOString());
	const live = new Map<string, { agent: LessonAgent; engine: PiEngine; handle?: PiTurnHandle }>();
	/** The model of the graph updates, from the newest turn. */
	let newest: PiEngine | undefined;
	const extraction = createExtractionPipeline({
		...stores,
		shownGraphStore: shown,
		keepRedundantChains: deps.store.sync.graph.keepsRedundantChains,
		engineFor: () => newest,
	});
	const failures = new Map<string, string>();
	const preparing = createWaitingInputs();
	/** Messages that the learner sent during a turn and that no turn took yet. */
	const waiting = new Map<string, LhMessage[]>();
	const dismissals = new Map<string, DismissInput>();
	/** The probe ended: the teacher starts after this turn. */
	const handoffs = new Map<string, LhMessage>();
	/**
	 * For a reply that stopped: what the screen shows after the last message, and no
	 * file has. Null: this app run found no such reply.
	 */
	const stopped = new Map<string, { after: string; shown: LhMessage[] } | null>();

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

	/** A failed reply, so the learner can try again. */
	function failedReply(record: ChatRecord): LhMessage {
		const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
		return {
			id: newMessageId(),
			role: "assistant",
			api: "openai-responses",
			provider: "chatgpt",
			model: record.settings?.model?.id ?? "unknown",
			content: [],
			stopReason: "error",
			errorMessage: REPLY_STOPPED,
			timestamp: Date.now(),
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: zero },
		} as unknown as LhMessage;
	}

	/** What the app needs after the last message of a turn that stopped. Empty: nothing. */
	function missingAfter(record: ChatRecord): LhMessage[] {
		const { id, conflictOf, messages } = record;
		// The handoff of a copy has the id of its lesson (ADR 0005).
		const handoff = buildProbeHandoffSteer(id, conflictOf);
		if (hasProbeDone(messages) && !steerDelivered(messages, handoff.id))
			return [handoff, failedReply(record)];
		const last = lastSaid(messages);
		const unanswered =
			last?.role === "user" || (last?.role === "custom" && NEEDS_REPLY.includes(last.customType));
		return unanswered || needsContinuation(messages) ? [failedReply(record)] : [];
	}

	/**
	 * A turn that stopped with the app leaves an input with no reply. No turn
	 * starts by itself: the session shows the failure and Try again. This saves
	 * nothing (ADR 0005, section 2). The next input of the learner saves it.
	 */
	function noteStop(record: ChatRecord) {
		const after = lastSaid(record.messages)?.id;
		const shown = after === undefined || live.has(record.id) ? [] : missingAfter(record);
		stopped.set(record.id, shown.length > 0 ? { after: after!, shown } : null);
	}

	/** The record as the screen shows it: a reply that stopped is a failed reply at its end. */
	function get(id: string): ChatRecord | null {
		const record = chats.getChat(id);
		if (!record) return null;
		if (!stopped.has(id)) noteStop(record);
		const stop = stopped.get(id);
		return stop && !live.has(id) && lastSaid(record.messages)?.id === stop.after
			? { ...record, messages: [...record.messages, ...stop.shown] }
			: record;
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

	/** The turn ended. `done`: with a complete reply. `isSaved`: false when the record has no reply of it. */
	function end(id: string, done: boolean, isSaved = true) {
		const engine = live.get(id)?.engine;
		try {
			applyDismissal(id);
		} catch (error) {
			console.warn("lesson: the dismissal was not saved", error);
		}
		live.delete(id);
		const record = chats.getChat(id);
		if (record && !isSaved) noteStop(record);
		const saved = new Set(record?.messages.map((m) => m.id));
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
				const record = chats.getChat(id);
				if (record) noteStop(record);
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
		// "Try again" adds no message, but the reply that stopped is now a part of the lesson.
		if (appends.length > 0 || stopped.get(id)) save(id, merged);
		stopped.set(id, null);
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
						graphNodes: () => shown.readNodes(),
						...(graphTools ? { graph: { ...stores, graphStore: shown } } : {}),
						jobs: context,
					},
					options,
				)
			: hasProbeDone(messages)
				? createTeacherAgent(context, options)
				: createProberAgent(
						{
							...context,
							...(graphTools ? { graphStore: shown } : {}),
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
					end(id, false, false);
				},
				onFinish: (all, aborted) => {
					const added = persistTurn(chats, id, messages.length, all, aborted);
					practiceResults.recordTurn(id);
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
		await preparing.during(id, (orStopped) => prepare(id, input, orStopped));
	}

	/** The model of the lesson, and the cheap one for the graph. */
	const openModels = async (record: ChatRecord) => ({
		engine: await deps.openEngine(record),
		cheap: (await deps.openCheapEngine?.()) ?? null,
	});

	/** Makes a summary first when the lesson is too long for the model. */
	async function compactFor(id: string, input: TurnInput, before: ChatRecord, engine: PiEngine) {
		await ensureCompacted(
			{
				...summaryOf(before, engine),
				projectMessages(current) {
					try {
						return [...current.messages, ...appendsFor(current, input)];
					} catch {
						return current.messages; // the checks of `start` refuse this input
					}
				},
			},
			id,
		);
		return true;
	}

	/** "Stop" came before the turn. The record keeps the input, and the learner can try again. */
	function keepInput(id: string, input: TurnInput) {
		const record = get(id);
		if (!record) throw new ChatInputError("Unknown chat");
		const appends = input.type === "retry" ? [] : appendsFor(record, input);
		if (appends.length > 0) {
			save(id, [...record.messages, ...appends]);
			noteStop(chats.getChat(id)!);
		}
		emit("record-changed", { chatId: id });
	}

	async function prepare(
		id: string,
		input: TurnInput,
		orStopped: <T>(step: Promise<T>) => Promise<T | null>,
	): Promise<void> {
		const before = get(id);
		if (!before) throw new ChatInputError("Unknown chat");
		// The input must fit the record before the phone asks for a model.
		if (input.type !== "steers") assertNativeSubmissionTarget(before.messages, input);
		if (input.type === "retry") retryDrops(before.messages);
		else appendsFor(before, input);
		const models = await orStopped(openModels(before));
		if (!models || !(await orStopped(compactFor(id, input, before, models.engine))))
			return keepInput(id, input);
		const record = get(id);
		if (!record) throw new ChatInputError("Unknown chat");
		start(record, input, models.engine, models.cheap);
	}

	return {
		get,
		run,
		assistants,
		practice: practiceResults,
		running: (id: string) => live.has(id),
		/** True while a reply runs or starts. Then the lesson cannot be deleted. */
		busy: (id: string) => live.has(id) || preparing.has(id),
		/** Throws a SoloRefusal when a new session has no model. */
		mustHaveModel: async () => void (await deps.openEngine({} as ChatRecord)),
		/** These lessons changed their place, for example to the Trash: another one can get the id. */
		forget(ids: readonly string[]) {
			for (const id of ids)
				for (const map of [failures, waiting, dismissals, handoffs, stopped]) map.delete(id);
		},
		failure: (id: string) => failures.get(id),
		/** The live turn's events, or null when no turn runs. */
		events: (id: string) => live.get(id)?.handle?.subscribe() ?? null,
		abort(id: string): boolean {
			const handle = live.get(id)?.handle;
			handle?.abort();
			return handle !== undefined || preparing.stop(id);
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
			const record = get(id);
			if (!record) throw new ChatInputError("Unknown chat");
			save(id, [...record.messages, ...dismissAppends(record, input)]);
			emit("record-changed", { chatId: id });
			return false;
		},
	};
}
