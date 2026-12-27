/**
 * The desktop lesson engine for the phone (issue 12). This is the entry of
 * the bundle `lh-solo-engine` (scripts/solo-engine/build.cjs): Metro, Jest and
 * `npm run hermes:run` all use that one file.
 */
import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { streamSimple as anthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import { streamSimple as google } from "@earendil-works/pi-ai/api/google-generative-ai";
import { streamSimple as mistral } from "@earendil-works/pi-ai/api/mistral-conversations";
import { streamSimple as completions } from "@earendil-works/pi-ai/api/openai-completions";
import { streamSimple as responses } from "@earendil-works/pi-ai/api/openai-responses";
import { streamSimple as piMessages } from "@earendil-works/pi-ai/api/pi-messages";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { MODELS } from "lh-model-catalog";
import { chatGPTStream } from "@orbitutor/server/agent/chatgpt-stream.ts";
import { DEFAULT_THINKING_ORDER } from "@orbitutor/core/settings";
import type { PiEngine } from "@orbitutor/server/agent/models.ts";
import { phoneChatGPTBridge } from "./chatgpt-bridge";
import { configureGoogle } from "./google-fetch";
import {
	createPracticeAgent,
	type AgentBuildOptions,
} from "@orbitutor/server/agent/teacher-agent.ts";
import { practiceTools, type PracticeToolContext } from "@orbitutor/server/agent/tools/practice.ts";

export {
	composeInstructions,
	createProberAgent,
	createTeacherAgent,
} from "@orbitutor/server/agent/teacher-agent.ts";
export {
	abortExtraction,
	createExtractionPipeline,
	extractionStatuses,
} from "@orbitutor/server/agent/subagents/extraction.ts";
export {
	compactionInFlight,
	effectiveThresholdTokens,
	ensureCompacted,
	kickCompaction,
} from "@orbitutor/server/server/compaction.ts";
export { graphSnapshot } from "@orbitutor/core/graph";
export { graphCostSummary } from "@orbitutor/core/cost-summary";
export type { AgentBuildOptions, TeachingAgent } from "@orbitutor/server/agent/teacher-agent.ts";
export type { PiEngine } from "@orbitutor/server/agent/models.ts";
export { chatGPTStreamError } from "@orbitutor/server/agent/chatgpt-stream.ts";
export { runPiTurn, type PiTurnHandle } from "@orbitutor/server/server/pi/ui-stream.ts";
export { collectToolCallIds } from "@orbitutor/server/server/pi/call-ids.ts";
export {
	persistTurn,
	triggerExtraction,
	TurnPersistenceError,
} from "@orbitutor/server/server/turn-service.ts";
export { configureChatGPT } from "./chatgpt-bridge";

// The assistants (issue 12 F1)
export { createJobRunner } from "@orbitutor/server/agent/subagents/runner.ts";
export { fireJobAbort, isJobLive } from "@orbitutor/server/agent/subagents/aborts.ts";
export {
	braveProvider,
	exaProvider,
	firecrawlProvider,
	ollamaProvider,
	resolveSearchEngineFor,
	tavilyProvider,
} from "@orbitutor/server/server/search.ts";
export { configureAssistants } from "./assistant-parts";

/** Tools that cannot run on the phone (no files, no PDFs until F2). */
export const PHONE_TOOLS_OFF: Record<string, boolean> = Object.fromEntries(
	["read", "ls", "find", "grep", "show_image", "pdf"].map((t) => [t, false]),
);

/** The desktop's practice agent. It does not filter its own tools, so the phone does. */
export function createPhonePracticeAgent(context: PracticeToolContext, options: AgentBuildOptions) {
	const tools = Object.entries(practiceTools(context)).filter(([t]) => !(t in PHONE_TOOLS_OFF));
	return createPracticeAgent(context, { ...options, tools: Object.fromEntries(tools) });
}

type Model = PiEngine["model"];
type Stream = PiEngine["streamFn"];
const STREAMS = {
	"anthropic-messages": anthropic,
	"google-generative-ai": google,
	"mistral-conversations": mistral,
	"openai-completions": completions,
	"openai-responses": responses,
	"pi-messages": piMessages,
} as unknown as Record<string, Stream | undefined>;

/** The chat models of a provider that the phone can use with a key. */
export function providerModels(provider: string): Model[] {
	const all = Object.values((MODELS as Record<string, Record<string, Model>>)[provider] ?? {});
	// Google's package has one fetch for the whole engine (google-fetch.ts).
	return all.filter(
		(m) => STREAMS[m.api] && (m.api !== "google-generative-ai" || provider === "google"),
	);
}
const CATALOG = providerModels("openai");

export const thinkingLevels = (model: Model): string[] => getSupportedThinkingLevels(model);

/** The desktop's rule: the chosen level, or the first default that the model supports. */
function levelFor(model: Model, chosen?: string) {
	const supported = getSupportedThinkingLevels(model);
	return clampThinkingLevel(
		model,
		(chosen as (typeof supported)[number] | undefined) ??
			DEFAULT_THINKING_ORDER.find((l) => supported.includes(l)) ??
			"off",
	);
}

/** The status at the start of a provider's error ("401 …", "OpenAI API error
 *  (401): …", after "Error: " or not), or the code in Google's JSON body. A
 *  number elsewhere in the text is not a status. */
const ERROR_STATUS =
	/^(?:\w*Error: )?(?:[\w .-]{1,60} error \(([45]\d\d)\)|([45]\d\d)\b)|"code":\s*([45]\d\d)\b/;

/**
 * The saved text of a provider's error. The provider's own text can have a part
 * of the key, so it is not saved. src/lib/user-error.ts has the message of each.
 * The rules are the desktop's (packages/ui lib/provider-error-text.ts): a 403
 * or a 404 can have another cause, so only the provider's words name the key or
 * the model.
 */
export function providerStreamError(message: string): string {
	const found = ERROR_STATUS.exec(message);
	const status = Number(found?.[1] ?? found?.[2] ?? found?.[3]);
	if (
		status === 402 ||
		status === 429 ||
		/quota|\brate.?limit|billing|credit balance|insufficient (?:balance|credit|funds)/i.test(
			message,
		)
	)
		return "The provider's usage limit is reached.";
	if (status === 401 || /api.?key|unauthori[sz]ed|authentication/i.test(message))
		return "The provider refused the API key.";
	// "404 status code (no body)" and "404 model: x" name a model, "404 Not Found" does not.
	if (status === 404 && /model|status code/i.test(message))
		return "The provider does not offer this model.";
	if (status >= 500 || /overloaded/i.test(message)) return "The provider is not available.";
	if (status === 403) return "The provider refused the request.";
	return "The reply stopped before it was complete.";
}

/** The same stream, with the saved text in place of the provider's error. */
function withSavedError(stream: Stream): Stream {
	return (model, context, options) => {
		const output = new AssistantMessageEventStream();
		void (async () => {
			for await (const event of await stream(model, context, options))
				output.push(
					event.type === "error" && event.reason === "error"
						? {
								...event,
								error: {
									...event.error,
									errorMessage: providerStreamError(event.error.errorMessage ?? ""),
								},
							}
						: event,
				);
			output.end();
		})();
		return output;
	};
}

/** A provider's model with the learner's key (the desktop's piEngineForSpec). */
export function keyEngine(
	model: Model,
	apiKey: string,
	doFetch: typeof fetch,
	thinking?: string,
): PiEngine {
	const level = levelFor(model, thinking);
	const isGoogle = model.api === "google-generative-ai";
	if (isGoogle) configureGoogle(doFetch);
	return {
		model,
		level,
		streamFn: (requestModel, context, options) =>
			withSavedError(STREAMS[model.api]!)(
				requestModel.provider === "anthropic"
					? ({
							...requestModel,
							compat: { ...requestModel.compat, supportsMessageThreads: false },
						} as Model)
					: requestModel,
				context,
				{
					...options,
					apiKey,
					...(isGoogle ? {} : { fetch: doFetch }),
					reasoning: level === "off" ? undefined : level,
				},
			),
	};
}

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

export function chatGPTEngine(model: Model, doFetch: typeof fetch, thinking?: string): PiEngine {
	const level = levelFor(model, thinking);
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
export const modelCatalog = () =>
	[
		...CATALOG.flatMap((m) => chatGPTModel(m.id) ?? []),
		...Object.keys(MODELS).flatMap(providerModels),
	].map(({ provider, id, contextWindow }) => ({ provider, id, contextWindow }));
