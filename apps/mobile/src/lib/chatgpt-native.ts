/**
 * The phone's parts of the ChatGPT sign-in: the return address (native module
 * modules/loopback-auth), the sign-in sheet, and the Keychain. Null on a build
 * without the native module. Tests mock this file.
 */
import { getRandomBytes, randomUUID } from "expo-crypto";
import * as Linking from "expo-linking";
import { requireOptionalNativeModule } from "expo-modules-core";
import * as SecureStore from "expo-secure-store";

import type { NativeLoopbackAuth } from "../../modules/loopback-auth/src";
import { ChatGPTAuth, type SavedState } from "./chatgpt-auth";
import { checkOpenAIUrl, closeOpenAISheet, openAIFetch, openOpenAISheet } from "./openai-network";

const KEY = "lh.chatgpt.v1";
const OPTIONS: SecureStore.SecureStoreOptions = {
	keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
/** The sheet closes on a link of the app. From Safari, this link opens Settings. */
const RETURN_URL = "orbitutor://settings";

export interface ChatGPTPhone {
	auth: ChatGPTAuth;
	fetch: typeof fetch;
}

let instance: ChatGPTPhone | null = null;

export function chatGPTPhone(): ChatGPTPhone | null {
	if (instance) return instance;
	const native = requireOptionalNativeModule<NativeLoopbackAuth>("LoopbackAuth");
	if (!native) return null;
	let listener: { remove(): void } | null = null;
	const stopListening = () => {
		listener?.remove();
		listener = null;
		native.stop();
	};
	const auth = new ChatGPTAuth({
		fetch: openAIFetch,
		now: Date.now,
		randomBytes: getRandomBytes,
		randomUUID,
		async load() {
			const raw = await SecureStore.getItemAsync(KEY, OPTIONS);
			return raw === null ? null : (JSON.parse(raw) as SavedState);
		},
		save: (state) => SecureStore.setItemAsync(KEY, JSON.stringify(state), OPTIONS),
		listen(state, onCallback) {
			stopListening();
			listener = native.addListener("loopbackAuthCallback", (event) => onCallback(event.url));
			return native.start(state, RETURN_URL);
		},
		stopListening,
		openSheet: (url) => openOpenAISheet(url, RETURN_URL),
		closeSheet: closeOpenAISheet,
		openSafari: async (url) => void (await Linking.openURL(checkOpenAIUrl(url))),
		verify: (...args) => native.verifyRS256(...args),
	});
	instance = { auth, fetch: openAIFetch };
	return instance;
}
