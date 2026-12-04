/**
 * The only way from app code to the internet (issue 16, D-024). It reaches
 * only OpenAI's two hosts, over HTTPS, and it refuses redirects, so a token
 * cannot go to another server. iOS checks the certificate. The lint guard of
 * docs/TRANSPORT-SECURITY.md lets only this file import these two packages.
 */
import { fetch as expoFetch } from "expo/fetch";
import * as WebBrowser from "expo-web-browser";

const HOSTS = ["https://auth.openai.com", "https://api.openai.com"];

export function checkOpenAIUrl(url: string): string {
	const parsed = new URL(url);
	if (!HOSTS.includes(parsed.origin) || parsed.username || parsed.password)
		throw new Error("openai-network: this address is not allowed");
	return parsed.toString();
}

/** A streaming fetch to OpenAI, with no cookies. */
export const openAIFetch = ((url: string, init: RequestInit = {}) =>
	expoFetch(checkOpenAIUrl(url), {
		...(init as Parameters<typeof expoFetch>[1]),
		redirect: "error",
		credentials: "omit",
	})) as unknown as typeof fetch;

/** The system's sign-in sheet. It ends when the sheet closes. */
export async function openOpenAISheet(url: string, returnURL: string): Promise<void> {
	await WebBrowser.openAuthSessionAsync(checkOpenAIUrl(url), returnURL);
}

export function closeOpenAISheet(): void {
	WebBrowser.dismissAuthSession();
}
