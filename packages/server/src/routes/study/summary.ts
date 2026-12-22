/**
 * GET /api/study/summary?tz=<IANA> (slice L6): the streak, the rest days
 * left this week, the month calendar and the counts, for the home screen and
 * the phone's Practice tab. The client sends its IANA time zone name; a
 * missing or unknown name falls back to UTC, and the body says so
 * (`timeZoneFallback`). It reads the chats and the L1 review ledger. The
 * first call can write the one-time L1 backfill (no request input goes in).
 */
import { studySummaryFor } from "#server/server/study.ts";

export async function GET(req: Request) {
	const timeZone = new URL(req.url).searchParams.get("tz");
	return Response.json(studySummaryFor(timeZone));
}
