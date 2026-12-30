import { syncRequest } from "#server/server/sync/request.ts";
import { good, SyncServiceError } from "#server/server/sync/answers.ts";
import { readManifest } from "#server/server/sync/manifest.ts";

/**
 * GET /api/sync/manifest?after=<family> (ADR 0005, section 1): the hash and the
 * state of each lesson on this computer, 1000 on a page. `next` is the `after`
 * of the next page. Each page also has the hash of the graph, of the folders and
 * of the practice ledger.
 */
export const GET = (request: Request) => syncRequest(request, async () => {
	const after = new URL(request.url).searchParams.get("after");
	if (after !== null && !/^[A-Za-z0-9_-]{1,128}$/.test(after)) throw new SyncServiceError("bad-id");
	return good(await readManifest(after));
});
