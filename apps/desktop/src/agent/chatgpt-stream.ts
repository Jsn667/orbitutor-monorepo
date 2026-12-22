/**
 * The desktop's ChatGPT stream: the shared stream (ADR 0002) with the
 * desktop bridge, which asks the Electron process for the account.
 */
import type { Api, SimpleStreamOptions, StreamFunction } from "@earendil-works/pi-ai";
import { chatGPTStream as sharedChatGPTStream, type ChatGPTBridge } from "@orbitutor/server/agent/chatgpt-stream.ts";
import { chatGPTAbortController, chatGPTDenial, chatGPTLease, chatGPTScope, chatGPTScopeCurrent } from "./chatgpt-bridge.ts";
import type { ChatGPTDispatchLifecycle } from "./chatgpt-request-cycle.ts";
export { chatGPTHistory, chatGPTPayload, chatGPTStreamError } from "@orbitutor/server/agent/chatgpt-stream.ts";

export const desktopChatGPTBridge: ChatGPTBridge = {
	scope: chatGPTScope,
	scopeCurrent: chatGPTScopeCurrent,
	lease: chatGPTLease,
	denial: chatGPTDenial,
	abortController: chatGPTAbortController,
};

export function chatGPTStream(background: () => boolean, lifecycle?: ChatGPTDispatchLifecycle): StreamFunction<Api, SimpleStreamOptions> {
	return sharedChatGPTStream(desktopChatGPTBridge, background, lifecycle);
}
