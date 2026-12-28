/**
 * The web search of the research assistant on this phone (issue 12 F1): the
 * desktop's search engines and its rule for the choice. A key goes only to
 * its own service (D-026).
 */
import {
	braveProvider,
	exaProvider,
	firecrawlProvider,
	ollamaProvider,
	resolveSearchEngineFor,
	tavilyProvider,
} from "lh-solo-engine";

import { SEARCH_ENGINES, type SearchEngineId, type SearchProvider } from "@/lib/shared";

const MAKE = {
	tavily: tavilyProvider,
	brave: braveProvider,
	exa: exaProvider,
	firecrawl: firecrawlProvider,
	ollama: ollamaProvider,
};

const BY_STATUS: Record<number, string> = {
	401: "The search service refused the key.",
	403: "The search service refused the key.",
	402: "The usage limit of the search service is reached.",
	429: "The usage limit of the search service is reached.",
};

/** The search engine, or null when it has no key. `keys` has the desktop's names. */
export function phoneSearch(
	chosen: SearchEngineId | undefined,
	keys: Record<string, string>,
	fetchFor: (provider: string) => typeof fetch,
): SearchProvider | null {
	const { engine, key } = resolveSearchEngineFor(
		chosen,
		Object.fromEntries(SEARCH_ENGINES.map((e) => [e.id, keys[e.envVar]])),
	);
	if (!engine || !key) return null;
	return {
		id: engine,
		async search(query, count) {
			let status = 0;
			const doFetch = (async (url: string, init?: RequestInit) => {
				const response = await fetchFor(`search-${engine}`)(url, init);
				status = response.status;
				return response;
			}) as typeof fetch;
			try {
				return await MAKE[engine](key, doFetch).search(query, count);
			} catch {
				// The error can have the service's own text, with a part of the key.
				throw new Error(BY_STATUS[status] ?? "The search service did not answer.");
			}
		},
	};
}
