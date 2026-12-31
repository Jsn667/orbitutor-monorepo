import { goodBytes } from "#server/server/sync/answers.ts";
import { countRequest } from "#server/server/sync/lessons.ts";
import { syncRequest } from "#server/server/sync/request.ts";
import { sendLedger } from "#server/server/sync/shared.ts";

/** GET /api/sync/practice (ADR 0005, section 6): the practice ledger. A phone sends no ledger, so there is no POST. */
export const GET = (request: Request) => syncRequest(request, async () => {
	countRequest(" practice");
	return goodBytes(await sendLedger(), "application/json");
});
