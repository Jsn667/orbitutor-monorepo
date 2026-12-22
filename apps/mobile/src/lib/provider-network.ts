/**
 * The only way from app code to the internet (D-024, D-026). A request names
 * its provider and reaches only that provider's addresses, over HTTPS. It
 * refuses redirects, so a key or a token cannot go to another server. iOS
 * checks the certificate. The lint guard of docs/TRANSPORT-SECURITY.md lets
 * only this file import these two packages.
 */
import { fetch as expoFetch } from "expo/fetch";
import * as WebBrowser from "expo-web-browser";

import { PROVIDER_HOSTS } from "./provider-hosts";

export function checkProviderUrl(provider: string, url: string): string {
	const parsed = new URL(url);
	const hosts = Object.hasOwn(PROVIDER_HOSTS, provider) ? PROVIDER_HOSTS[provider]! : [];
	if (!hosts.includes(parsed.origin) || parsed.username || parsed.password)
		throw new Error("provider-network: this address is not allowed");
	return parsed.toString();
}

/** A streaming fetch to one provider, with no cookies. */
export function providerFetch(provider: string): typeof fetch {
	return ((input: string | URL, init: RequestInit = {}) =>
		expoFetch(checkProviderUrl(provider, String(input)), {
			...(init as Parameters<typeof expoFetch>[1]),
			redirect: "error",
			credentials: "omit",
		})) as unknown as typeof fetch;
}

/** The system's sign-in sheet for ChatGPT. It ends when the sheet closes. */
export async function openChatGPTSheet(url: string, returnURL: string): Promise<void> {
	await WebBrowser.openAuthSessionAsync(checkProviderUrl("chatgpt", url), returnURL);
}

export function closeChatGPTSheet(): void {
	WebBrowser.dismissAuthSession();
}
