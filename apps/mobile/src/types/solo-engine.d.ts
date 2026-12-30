/**
 * The types of the lesson engine bundle (src/solo/engine/entry.ts, built by
 * scripts/solo-engine/build.cjs). Only what the app uses. The engine's own
 * source has Node types that the app's type check does not know.
 */
declare module "lh-solo-engine" {
	import type {
		CallUsage,
		ChatRecord,
		ChatSettings,
		ChatStore,
		GraphCostSummary,
		GraphNode,
		GraphSnapshot,
		GraphStore,
		JobRecord,
		JobStore,
		LhMessage,
		PracticeSource,
		SearchEngineId,
		SearchProvider,
		SearchStatus,
	} from "@/lib/shared";

	export interface EngineModel {
		id: string;
		api: string;
		provider: string;
		contextWindow: number;
		name: string;
		baseUrl: string;
		input: string[];
	}
	/** A model and the function that streams its replies. */
	export interface PiEngine {
		model: EngineModel;
		level: string;
		streamFn: (model: EngineModel, context: unknown, options?: unknown) => unknown;
	}
	export interface LessonAgent {
		steer(message: LhMessage): void;
		state: { messages: LhMessage[]; tools: { name: string }[] };
	}
	interface AgentOptions {
		engine: PiEngine;
		messages: readonly LhMessage[];
		chatId: string;
		toolToggles: Record<string, boolean>;
		onUsage(usage: {
			input: number;
			output: number;
			cacheRead: number;
			cacheWrite: number;
			cacheWrite1h?: number;
			reasoning?: number;
		}): void;
	}
	/** What the tools need to start an assistant. */
	interface JobContext {
		chatId: string;
		jobStore: JobStore;
		spawn(job: JobRecord, input: unknown): void;
	}
	interface AgentContext extends JobContext {
		chatStore: ChatStore;
	}
	/** The learner's graph, for the agents that may read it. */
	interface Stores {
		chatStore: ChatStore;
		graphStore: GraphStore;
	}
	export function createProberAgent(
		context: AgentContext & { deliver(steer: LhMessage): void; graphStore?: GraphStore },
		options: AgentOptions,
	): LessonAgent;
	export function createTeacherAgent(context: AgentContext, options: AgentOptions): LessonAgent;

	export function createPhonePracticeAgent(
		context: {
			chatId: string;
			chatStore: ChatStore;
			graphNodes(): readonly GraphNode[];
			graph?: Stores;
			jobs?: JobContext;
		},
		options: AgentOptions,
	): LessonAgent;
	/** The system prompt of an agent. */
	export function composeInstructions(agent: "prober" | "teacher" | "practice"): string;

	// The knowledge graph
	export interface ExtractionPipeline {
		runExtraction(chatId: string): Promise<unknown>;
	}
	export function createExtractionPipeline(
		deps: Stores & {
			engineFor(): PiEngine | undefined;
			/** What the models read. The merge always uses `graphStore`. */
			shownGraphStore?: GraphStore;
			/** True when the merge must erase no redundant argument. */
			keepRedundantChains?: () => boolean;
		},
	): ExtractionPipeline;
	/** Starts a graph update when the session has enough new text. Never throws. */
	export function triggerExtraction(
		stores: Stores,
		pipeline: ExtractionPipeline,
		chatId: string,
		chunkTokens: number,
	): void;
	export function extractionStatuses(): {
		chatId: string;
		part?: { i: number; n: number };
		phase: string;
		startedAt: number;
		usage: unknown;
	}[];
	export function abortExtraction(chatId: string): boolean;
	export function graphSnapshot(stores: Stores): GraphSnapshot;
	export function graphCostSummary(
		input: { chats: Pick<ChatRecord, "title" | "extractions">[]; sources: never[] },
		price: () => null,
	): GraphCostSummary;

	/** The rules of the two-way sync (ADR 0005). */
	export const sync: typeof import("@orbitutor/core/sync/index");

	// Long lessons
	export interface CompactionDeps {
		chatStore: ChatStore;
		engine: PiEngine;
		canStart(): boolean;
		modelId: string;
		kind: "teach" | "practice" | "probe";
		thresholdTokens: number;
		systemPromptTokens: number;
		projectMessages?(record: ChatRecord): readonly LhMessage[];
	}
	/** Waits for a running summary, and makes one when the session is too long. */
	export function ensureCompacted(deps: CompactionDeps, chatId: string): Promise<void>;
	/** Starts a summary in the background when the session is too long. */
	export function kickCompaction(deps: () => CompactionDeps | null, chatId: string): void;
	export function compactionInFlight(chatId: string): boolean;
	export function effectiveThresholdTokens(setting: number, contextWindow: number): number;

	export interface PiTurnHandle {
		/** The turn's events from its start, then live. A cancel ends only this view. */
		subscribe(): ReadableStream<Uint8Array>;
		abort(): void;
	}
	export function runPiTurn(spec: {
		agent: LessonAgent;
		usedToolCallIds: ReadonlySet<string>;
		updateFlushMs?: number;
		onError(error: unknown): string;
		onSettleError(error: unknown): string;
		onSettleFailure(error: unknown, reported?: string): void;
		onFinish(messages: LhMessage[], aborted: boolean): void;
	}): PiTurnHandle;
	export function collectToolCallIds(messages: readonly LhMessage[]): string[];
	/** Saves the new messages of a turn. Throws TurnPersistenceError. */
	export function persistTurn(
		store: ChatStore,
		chatId: string,
		baseCount: number,
		messages: readonly LhMessage[],
		aborted: boolean,
	): LhMessage[];
	/** Makes a practice session from steps of a lesson. The status is 200, 404, 409 or 500. */
	export function startStepPractice(
		deps: {
			chatStore: ChatStore;
			graphStore: Pick<GraphStore, "readNodes" | "readChains">;
			strong: ChatSettings | undefined;
		},
		source: PracticeSource,
	): { status: number; body: unknown };
	export class TurnPersistenceError extends Error {}
	export function chatGPTStreamError(message: string): string;
	export function configureChatGPT(accessToken: () => Promise<string>): void;
	export const PHONE_TOOLS_OFF: Record<string, boolean>;
	export function chatGPTModel(id: string): EngineModel | null;
	export function modelCatalog(): { provider: string; id: string; contextWindow: number }[];
	export function chatGPTEngine(
		model: EngineModel,
		doFetch: typeof fetch,
		thinking?: string,
	): PiEngine;
	/** The chat models of a provider (an id of AUTH_PROVIDER_KEYS) that the phone can use. */
	export function providerModels(provider: string): EngineModel[];
	/** The saved text of a provider's error. */
	export function providerStreamError(message: string): string;
	export function thinkingLevels(model: EngineModel): string[];
	/** A model that the learner's own API key pays for. */
	export function keyEngine(
		model: EngineModel,
		apiKey: string,
		doFetch: typeof fetch,
		thinking?: string,
	): PiEngine;

	// The assistants (F1)
	export interface JobRunner {
		/** Runs one job to its end. */
		runJob(jobId: string, input?: unknown): Promise<void>;
	}
	export function createJobRunner(deps: {
		chatStore: ChatStore;
		jobStore: JobStore;
		/** The result is saved and waits for the lesson. */
		deliver(steer: LhMessage): Promise<void>;
		/** Undefined: the job is refused, because it has no model. */
		engineFor(): PiEngine | undefined;
		searchProvider?(): SearchProvider | null;
		/** A text refuses the job. */
		providerKeyMissing?(): { error: string } | null;
	}): JobRunner;
	export function fireJobAbort(jobId: string): boolean;
	type MakeSearch = (key: string, doFetch: typeof fetch) => SearchProvider;
	export const tavilyProvider: MakeSearch;
	export const braveProvider: MakeSearch;
	export const exaProvider: MakeSearch;
	export const firecrawlProvider: MakeSearch;
	export const ollamaProvider: MakeSearch;
	export function resolveSearchEngineFor(
		pinned: SearchEngineId | undefined,
		keys: Partial<Record<SearchEngineId, string>>,
	): SearchStatus & { key: string | null };
	export function configureAssistants(parts: {
		runDemo(
			html: string,
			options?: { probe?: string; settleMs?: number },
		): Promise<{
			consoleErrors: string[];
			pageErrors: string[];
			failedRequests: string[];
			probeResult?: unknown;
			ok: boolean;
		}>;
		renderSvg(svg: string): Promise<string>;
		readPage(url: string, init?: { signal?: AbortSignal }): Promise<unknown>;
	}): void;
	export type { CallUsage };
}
