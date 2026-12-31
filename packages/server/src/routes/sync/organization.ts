import { good, goodBytes } from "#server/server/sync/answers.ts";
import { checkFreePlace, countRequest } from "#server/server/sync/lessons.ts";
import { SERVICE_LIMITS } from "#server/server/sync/limits.ts";
import { bodyOf, syncRequest } from "#server/server/sync/request.ts";
import { receiveFolders, sendFolders } from "#server/server/sync/shared.ts";

/**
 * POST /api/sync/organization (ADR 0005, sections 1 and 6): the folders and the folders of the notes of a phone.
 * The computer adds what it does not have. The same request two times changes nothing more.
 */
export const POST = (request: Request) => syncRequest(request, async (device) => {
	countRequest(" organization");
	checkFreePlace();
	return good(await receiveFolders(await bodyOf(request, SERVICE_LIMITS.bodyBytes), device));
});

/** GET /api/sync/organization: the same of this computer. */
export const GET = (request: Request) => syncRequest(request, async () => {
	countRequest(" organization");
	return goodBytes(await sendFolders(), "application/json");
});
