/**
 * The phone's ChatGPT bridge (ADR 0002). The shared stream
 * (packages/server/src/agent/chatgpt-stream.ts) gets the account through a
 * bridge: the desktop asks its Electron process, and the phone has the
 * account itself.
 */
import type { ChatGPTBridge } from "@orbitutor/server/agent/chatgpt-stream.ts";

let token: (() => Promise<string>) | null = null;

/** The app gives the engine a fresh access token for each request. */
export function configureChatGPT(accessToken: () => Promise<string>): void {
	token = accessToken;
}

export const phoneChatGPTBridge: ChatGPTBridge = {
	scope: (selectedModelId) => ({
		accountId: "phone",
		epoch: 0,
		authorityRevision: 0,
		selectedModelId,
	}),
	scopeCurrent: () => token !== null,
	async lease() {
		if (!token) throw new Error("expired");
		try {
			return { accessToken: await token() };
		} catch (error) {
			// The stream makes its error text from these words.
			const code = (error as { code?: unknown }).code;
			throw new Error(code === "network" ? "connection failed" : "expired", { cause: error });
		}
	},
	denial: async () => "other",
	abortController: () => ({ controller: new AbortController(), release: () => {} }),
};
