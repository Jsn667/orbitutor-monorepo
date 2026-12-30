import { good, goodBytes, SyncServiceError } from "#server/server/sync/answers.ts";
import { checkFamilyId, checkFreePlace, countRequest, receiveLesson } from "#server/server/sync/lessons.ts";
import { SERVICE_LIMITS } from "#server/server/sync/limits.ts";
import { bodyOf, syncRequest } from "#server/server/sync/request.ts";
import { runWork } from "#server/server/sync/run-work.ts";

type Context = { params: Promise<{ family: string }> };

/**
 * POST /api/sync/lessons/<family> (ADR 0005, section 1): the delete records of
 * a phone and one version, or only the records. The body is
 * `{ versions, deletes, unavailable? }`. The computer merges it, saves it, reads
 * it again and answers with the hash. The same request two times changes nothing more.
 */
export const POST = (request: Request, { params }: Context) => syncRequest(request, async (device) => {
	const { family } = await params;
	checkFamilyId(family);
	countRequest(family);
	checkFreePlace();
	return good(await receiveLesson(family, await bodyOf(request, SERVICE_LIMITS.bodyBytes), device));
});

/**
 * GET /api/sync/lessons/<family>?version=<key>: the delete records, the names of
 * all versions and the first version. With `version`, only this version. The
 * Trash does not travel.
 */
export const GET = (request: Request, { params }: Context) => syncRequest(request, async () => {
	const { family } = await params;
	const version = new URL(request.url).searchParams.get("version");
	checkFamilyId(family);
	if (version !== null && !/^[0-9a-f]{64}$/.test(version)) throw new SyncServiceError("bad-id");
	countRequest(family);
	const read = await runWork("readLesson", { family, version });
	if (read.state === "ok") return goodBytes(read.body, "application/json");
	throw new SyncServiceError(read.state === "missing" || read.state === "no-version" ? "not-found" : read.state);
});
