import type { Model } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import type { SubscriptionConnections } from "@orbitutor/server/agent/subscription-providers.ts";
import { chatGPTBackgroundAllowed, chatGPTConnected, chatGPTModel, chatGPTModels, chatGPTScopeCurrent, onChatGPTChange, refreshChatGPTModels } from "./chatgpt-bridge.ts";
import { chatGPTStream } from "./chatgpt-stream.ts";
import { nativeSubscriptionId, nativeSubscriptionConnected, nativeSubscriptionBackgroundAllowed, nativeAdmissionCurrent, nativeSubscriptionModel, nativeSubscriptionModels, onNativeSubscriptionChange, refreshSubscriptionModels } from "./subscription-bridge.ts";
import { nativeSubscriptionStream } from "./subscription-stream.ts";

/** The desktop's subscription connections for the shared engine
 * (configureSubscriptionConnections, installed by bootDesktop): the ChatGPT
 * plan bridge and the native subscription bridge, each reaching its owner over
 * the Electron IPC or the web/dev runtime (subscription-runtime.ts). */
export const desktopSubscriptionConnections: SubscriptionConnections = {
	connected(provider) {
		if (provider === "chatgpt") return chatGPTConnected();
		const native = nativeSubscriptionId(provider); return !!native && nativeSubscriptionConnected(native);
	},
	backgroundAllowed(provider) {
		if (provider === "chatgpt") return chatGPTBackgroundAllowed();
		const native = nativeSubscriptionId(provider);
		return native ? nativeSubscriptionBackgroundAllowed(native) : true;
	},
	scopeCurrent(provider, scope) {
		if (provider === "chatgpt") return chatGPTScopeCurrent(scope);
		const native = nativeSubscriptionId(provider); return !!native && nativeAdmissionCurrent(native, scope);
	},
	onChange(listener) {
		const stopChatGPT = onChatGPTChange(listener), stopNative = onNativeSubscriptionChange(listener);
		return () => { stopChatGPT(); stopNative(); };
	},
	refreshModels(provider) {
		return Promise.all([
			// The subscription bridge still trusts only the bundled OpenAI catalog.
			!provider || provider === "chatgpt" ? refreshChatGPTModels(getBuiltinModels("openai").filter((m): m is Model<"openai-responses"> => m.api === "openai-responses")) : Promise.resolve(),
			!provider || nativeSubscriptionId(provider) ? refreshSubscriptionModels() : Promise.resolve(),
		]).then(() => {});
	},
	model(provider, id) {
		return provider === "chatgpt" ? chatGPTModel(id) : nativeSubscriptionId(provider) ? nativeSubscriptionModel(provider, id) : undefined;
	},
	models() {
		return [...chatGPTModels(), ...nativeSubscriptionModels()];
	},
	stream(provider, models, background, lifecycle) {
		if (provider === "chatgpt") return chatGPTStream(background, lifecycle);
		const native = nativeSubscriptionId(provider);
		if (!native) throw new Error(`${provider} is not a subscription provider.`);
		return nativeSubscriptionStream(models.getProvider(native)!, background, lifecycle);
	},
};
