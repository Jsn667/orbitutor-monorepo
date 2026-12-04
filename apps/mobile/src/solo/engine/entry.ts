/**
 * The desktop lesson engine for the phone (issue 12). This is the entry of
 * the bundle `lh-solo-engine` (scripts/solo-engine/build.cjs): Metro, Jest and
 * `npm run hermes:run` all use that one file.
 */
import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { OPENAI_MODELS } from "@earendil-works/pi-ai/providers/openai.models";
import { chatGPTStream } from "@orbitutor/server/agent/chatgpt-stream.ts";
import { DEFAULT_THINKING_ORDER } from "@orbitutor/core/settings";
import type { PiEngine } from "@orbitutor/server/agent/models.ts";
import { phoneChatGPTBridge } from "./chatgpt-bridge";

export { createProberAgent, createTeacherAgent } from "@orbitutor/server/agent/teacher-agent.ts";
export type { AgentBuildOptions, TeachingAgent } from "@orbitutor/server/agent/teacher-agent.ts";
export type { PiEngine } from "@orbitutor/server/agent/models.ts";
export { chatGPTStreamError } from "@orbitutor/server/agent/chatgpt-stream.ts";
export { runPiTurn, type PiTurnHandle } from "@orbitutor/server/server/pi/ui-stream.ts";
export { collectToolCallIds } from "@orbitutor/server/server/pi/call-ids.ts";
export { persistTurn, TurnPersistenceError } from "@orbitutor/server/server/turn-service.ts";
export { configureChatGPT } from "./chatgpt-bridge";

/** Tools that cannot run on the phone (no files, no sub-agents). */
export const PHONE_TOOLS_OFF: Record<string, boolean> = Object.fromEntries(
	["read", "ls", "find", "grep", "show_image", "research", "pdf", "demo", "visual"].map((t) => [
		t,
		false,
	]),
);

type Model = PiEngine["model"];
const CATALOG = Object.values(OPENAI_MODELS) as unknown as Model[];

/** The engine's facts for a model of the ChatGPT plan (the desktop's rule): null when unknown. */
export function chatGPTModel(id: string): Model | null {
	const known = CATALOG.find((m) => m.id === id && m.api === "openai-responses");
	return known
		? {
				...known,
				provider: "chatgpt",
				headers: undefined,
				samplingParams: undefined,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			}
		: null;
}

export function chatGPTEngine(model: Model, doFetch: typeof fetch): PiEngine {
	const supported = getSupportedThinkingLevels(model);
	const level = clampThinkingLevel(
		model,
		DEFAULT_THINKING_ORDER.find((l) => supported.includes(l)) ?? "off",
	);
	const stream = chatGPTStream(phoneChatGPTBridge, () => false);
	return {
		model,
		level,
		streamFn: (requestModel, context, options) =>
			stream(requestModel, context, {
				...options,
				fetch: doFetch,
				reasoning: level === "off" ? undefined : level,
			}),
	};
}

/** Each known model's context window, as the desktop's `GET /api/models` gives it. */
export const chatGPTCatalog = () =>
	CATALOG.filter((m) => m.api === "openai-responses").map((m) => ({
		provider: "chatgpt",
		id: m.id,
		contextWindow: m.contextWindow,
	}));
