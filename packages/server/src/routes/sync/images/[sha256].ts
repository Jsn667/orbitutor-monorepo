import { good, goodBytes, SyncServiceError } from "#server/server/sync/answers.ts";
import { checkFamilyId, checkFreePlace } from "#server/server/sync/lessons.ts";
import { bodyOf, syncRequest } from "#server/server/sync/request.ts";
import { runWork } from "#server/server/sync/run-work.ts";
import { isPictureId, PICTURE_LIMITS } from "#server/store/sync-pictures.ts";

type Context = { params: Promise<{ sha256: string }> };
async function pictureId(params: Context["params"]): Promise<string> {
	const { sha256 } = await params;
	if (!isPictureId(sha256)) throw new SyncServiceError("bad-id");
	return sha256;
}

/**
 * PUT /api/sync/images/<sha256> (ADR 0005, section 1): a picture of a lesson
 * that comes later. It waits one day for the lesson.
 */
export const PUT = (request: Request, { params }: Context) => syncRequest(request, async () => {
	const id = await pictureId(params);
	checkFreePlace();
	const answer = await runWork("takePicture", { id, bytes: await bodyOf(request, PICTURE_LIMITS.bytes + 1) });
	if (answer === "ok") return good({ id });
	throw new SyncServiceError(answer === "full" ? "try-later" : answer === "too-large" ? "too-large" : "bad-picture");
});

/** GET /api/sync/images/<sha256>?family=<family>: the bytes of a picture of this lesson. */
export const GET = (request: Request, { params }: Context) => syncRequest(request, async () => {
	const id = await pictureId(params);
	const family = new URL(request.url).searchParams.get("family") ?? "";
	checkFamilyId(family);
	const read = await runWork("readLessonPicture", { family, id });
	if (read.state === "ok") return goodBytes(read.bytes, read.type);
	throw new SyncServiceError(read.state === "missing" || read.state === "no-picture" ? "not-found" : read.state);
});
