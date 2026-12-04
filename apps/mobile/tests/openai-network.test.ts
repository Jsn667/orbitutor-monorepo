/** The only way to the internet reaches only OpenAI (D-024). */
import { checkOpenAIUrl, openAIFetch } from "@/lib/openai-network";

const mockFetch = jest.fn(async () => new Response("ok"));
jest.mock("expo/fetch", () => ({ fetch: (...args: unknown[]) => mockFetch(...(args as [])) }));
jest.mock("expo-web-browser", () => ({}));

it.each([
	"http://api.openai.com/v1/models",
	"https://api.openai.com.example.com/",
	"https://example.com/",
	"https://user@api.openai.com/",
	"https://api.openai.com:8443/",
])("refuses %s", (url) => {
	expect(() => checkOpenAIUrl(url)).toThrow("not allowed");
	expect(() => openAIFetch(url)).toThrow("not allowed");
	expect(mockFetch).not.toHaveBeenCalled();
});

it("refuses redirects and sends no cookies", async () => {
	await openAIFetch("https://api.openai.com/v1/models");
	expect(mockFetch).toHaveBeenCalledWith("https://api.openai.com/v1/models", {
		redirect: "error",
		credentials: "omit",
	});
});
