/**
 * A fake pi.dev for the manual model catalog refresh (POST /api/models), so
 * the suites never depend on the real feed. The instances reach it through
 * ORBITUTOR_E2E_MODEL_CATALOG_ORIGIN (contracts.ts `hostedEnv`), honoured
 * only in e2e test mode (apps/web/server/model-catalog-origin.ts).
 *
 * Deterministic: the OpenAI shard (the provider the seeded users' key is for)
 * serves FAKE_CATALOG_ROWS, shaped like pi.dev's feed, including its
 * `compat.supportsTemperature` on OpenAI Responses rows; every other shard
 * is 404 (pi's "unsupported shard", not a failure).
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

const ROUTE = { api: "openai-responses", provider: "openai", baseUrl: "https://api.openai.com/v1" } as const;
const BASE = {
	...ROUTE, type: "chat", reasoning: true, input: ["text", "image"],
	cost: { input: 1, output: 3, cacheRead: 0.1, cacheWrite: 0 }, contextWindow: 128_000, maxTokens: 16_000,
};

/** The OpenAI shard's rows. Ids no bundled Pi catalog has, so they import. */
export const FAKE_CATALOG_ROWS = [
	{ ...BASE, id: "e2e-catalog-temperature-false", name: "E2E catalog (temperature false)", compat: { supportsTemperature: false, supportsStrictMode: true } },
	{ ...BASE, id: "e2e-catalog-temperature-effort-none", name: "E2E catalog (temperature effort-none)", compat: { supportsTemperature: "effort-none", supportsStrictMode: true } },
] as const;

export interface FakeModelCatalog {
	/** The origin the instances fetch shards from. */
	origin: string;
	/** Paths (with query) requested so far. */
	requests: string[];
	close(): Promise<void>;
}

export async function startFakeModelCatalog(): Promise<FakeModelCatalog> {
	const requests: string[] = [];
	const server = http.createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://catalog.invalid");
		requests.push(`${url.pathname}${url.search}`);
		if (req.method === "GET" && url.pathname === "/api/models/providers/openai" && url.searchParams.get("types") === "chat") {
			res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(FAKE_CATALOG_ROWS));
			return;
		}
		res.writeHead(404).end();
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const { port } = server.address() as AddressInfo;
	return {
		origin: `http://127.0.0.1:${port}`,
		requests,
		close: () => new Promise<void>((resolve) => {
			server.closeAllConnections();
			server.close(() => resolve());
		}),
	};
}
