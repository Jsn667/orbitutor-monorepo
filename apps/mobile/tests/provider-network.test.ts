/** The only way to the internet reaches only the provider of the request (D-026). */
import { checkProviderUrl, providerFetch } from "@/lib/provider-network";

const mockFetch = jest.fn(async () => new Response("ok"));
jest.mock("expo/fetch", () => ({ fetch: (...args: unknown[]) => mockFetch(...(args as [])) }));
jest.mock("expo-web-browser", () => ({}));

it.each([
	["openai", "http://api.openai.com/v1/models"],
	["openai", "https://api.openai.com.example.com/"],
	["openai", "https://example.com/"],
	["openai", "https://user@api.openai.com/"],
	["openai", "https://api.openai.com:8443/"],
	["anthropic", "https://api.openai.com/v1/models"],
	["openai", "https://auth.openai.com/"],
	["unknown", "https://api.openai.com/"],
	["constructor", "https://api.openai.com/"],
])("%s cannot reach %s", (provider, url) => {
	expect(() => checkProviderUrl(provider, url)).toThrow("not allowed");
	expect(() => providerFetch(provider)(url)).toThrow("not allowed");
	expect(mockFetch).not.toHaveBeenCalled();
});

it("refuses redirects and sends no cookies, also when the caller asks for them", async () => {
	await providerFetch("openai")("https://api.openai.com/v1/models", {
		redirect: "follow",
		credentials: "include",
	});
	expect(mockFetch).toHaveBeenCalledWith("https://api.openai.com/v1/models", {
		redirect: "error",
		credentials: "omit",
	});
});
