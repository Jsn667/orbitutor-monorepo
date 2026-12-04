/**
 * The types of the lesson engine bundle (src/solo/engine/entry.ts, built by
 * scripts/solo-engine/build.cjs). Only what the app uses. The engine's own
 * source has Node types that the app's type check does not know.
 */
declare module "lh-solo-engine" {
	import type { CallUsage, ChatStore, JobStore, LhMessage } from "@/lib/shared";

	export interface EngineModel {
		id: string;
		api: string;
		provider: string;
		contextWindow: number;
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
	interface AgentContext {
		chatId: string;
		chatStore: ChatStore;
		jobStore: JobStore;
		spawn(): void;
	}
	export function createProberAgent(
		context: AgentContext & { deliver(steer: LhMessage): void },
		options: AgentOptions,
	): LessonAgent;
	export function createTeacherAgent(context: AgentContext, options: AgentOptions): LessonAgent;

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
	export class TurnPersistenceError extends Error {}
	export function chatGPTStreamError(message: string): string;
	export function configureChatGPT(accessToken: () => Promise<string>): void;
	export const PHONE_TOOLS_OFF: Record<string, boolean>;
	export function chatGPTModel(id: string): EngineModel | null;
	export function chatGPTCatalog(): { provider: string; id: string; contextWindow: number }[];
	export function chatGPTEngine(model: EngineModel, doFetch: typeof fetch): PiEngine;
	export type { CallUsage };
}
