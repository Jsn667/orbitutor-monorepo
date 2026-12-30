import { good, goodBytes } from "#server/server/sync/answers.ts";
import { checkFreePlace, countRequest } from "#server/server/sync/lessons.ts";
import { SERVICE_LIMITS } from "#server/server/sync/limits.ts";
import { bodyOf, syncRequest } from "#server/server/sync/request.ts";
import { receiveGraph, sendGraph } from "#server/server/sync/shared.ts";

/**
 * POST /api/sync/graph (ADR 0005, sections 1 and 6): the lines of the knowledge graph, the imported notes and what the learner removed of a phone.
 * The computer adds what it does not have. The same request two times changes nothing more.
 */
export const POST = (request: Request) => syncRequest(request, async (device) => {
	countRequest(" graph");
	checkFreePlace();
	return good(await receiveGraph(await bodyOf(request, SERVICE_LIMITS.bodyBytes), device));
});

/** GET /api/sync/graph: the same of this computer. */
export const GET = (request: Request) => syncRequest(request, async () => {
	countRequest(" graph");
	return goodBytes(await sendGraph(), "application/json");
});
