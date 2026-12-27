/** The search engine of research (issue 12 F1): the desktop's choice, and a key only to its own service (D-026). */
import { checkProviderUrl } from "@/lib/provider-network";
import { SEARCH_ENGINES } from "@/lib/shared";
import { phoneSearch } from "@/solo/phone-search";

const REPLIES: Record<string, unknown> = {
	tavily: { results: [{ title: "T", url: "https://a.example/", content: "s" }] },
	brave: { web: { results: [{ title: "T", url: "https://a.example/", description: "s" }] } },
	exa: { results: [{ title: "T", url: "https://a.example/", highlights: ["s"] }] },
	firecrawl: {
		success: true,
		data: { web: [{ title: "T", url: "https://a.example/", description: "s" }] },
	},
	ollama: { results: [{ title: "T", url: "https://a.example/", content: "s" }] },
};
const reply = (status: number, body: unknown) =>
	({
		ok: status < 300,
		status,
		json: async () => body,
		text: async () => JSON.stringify(body),
	}) as Response;

function network(answer: (provider: string) => Response | Error) {
	const sent: { provider: string; url: string; init: RequestInit }[] = [];
	const fetchFor = (provider: string) =>
		(async (url: string, init: RequestInit) => {
			sent.push({ provider, url: checkProviderUrl(provider, url), init });
			const response = answer(provider);
			if (response instanceof Error) throw response;
			return response;
		}) as unknown as typeof fetch;
	return { sent, fetchFor };
}

it.each(SEARCH_ENGINES)("$id: the key goes only to its own service", async ({ id, envVar }) => {
	const { sent, fetchFor } = network(() => reply(200, REPLIES[id]));
	const engine = phoneSearch(undefined, { [envVar]: "sk-search-key" }, fetchFor)!;
	expect(engine.id).toBe(id);
	expect(await engine.search("tides", 5)).toEqual([
		{ title: "T", url: "https://a.example/", snippet: "s" },
	]);
	expect(sent).toHaveLength(1);
	expect(sent[0]!.provider).toBe(`search-${id}`);
	expect(sent[0]!.url).not.toContain("sk-search-key");
	expect(JSON.stringify(sent[0]!.init.headers)).toContain("sk-search-key");
	for (const other of SEARCH_ENGINES.filter((e) => e.id !== id))
		expect(() => checkProviderUrl(`search-${other.id}`, sent[0]!.url)).toThrow("not allowed");
});

it("no key: no search engine", () => {
	expect(phoneSearch(undefined, { GEMINI_API_KEY: "k" }, network(Error).fetchFor)).toBeNull();
});

it("the chosen engine has no key: the phone does not use another one", () => {
	const keys = { BRAVE_API_KEY: "k" };
	const { fetchFor } = network(Error);
	expect(phoneSearch("tavily", keys, fetchFor)).toBeNull();
	expect(phoneSearch("brave", keys, fetchFor)?.id).toBe("brave");
	expect(phoneSearch(undefined, { ...keys, TAVILY_API_KEY: "k" }, fetchFor)?.id).toBe("tavily");
});

it.each(SEARCH_ENGINES)("$id: the text of the service is never in an error", async (engine) => {
	const keys = { [engine.envVar]: "sk-search-key" };
	const secret = "Bad key sk-search-key";
	const text = async (answer: Response | Error) =>
		phoneSearch(engine.id, keys, network(() => answer).fetchFor)!
			.search("tides", 5)
			.then(String, (e: Error) => e.message);
	const body = { detail: { error: secret } };
	expect(await text(reply(401, body))).toBe("The search service refused the key.");
	expect(await text(reply(429, body))).toBe("The usage limit of the search service is reached.");
	expect(await text(reply(500, body))).toBe("The search service did not answer.");
	expect(await text(new Error(secret))).toBe("The search service did not answer.");
});
