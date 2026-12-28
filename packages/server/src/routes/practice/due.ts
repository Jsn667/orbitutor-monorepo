import { stores } from "#server/server/index.ts";
import { duePracticeSteps } from "#server/server/practice.ts";

/**
 * GET /api/practice/due (slice L3, docs/practice/PLAN.md 5): the due steps of
 * all lessons, most overdue first, each with its lesson title, step title,
 * strength level, due time and number of practice sessions. The home screen,
 * the sidebar and the phone's Practice tab (through the gateway) show them.
 * It takes no input and calls no model. The body holds the steps that are
 * due in the next two days too: only the client knows its local day
 * (core/practice-due.ts, `dueToday`).
 *
 * 500: the ledger cannot be read.
 */
export async function GET(): Promise<Response> {
	try {
		return Response.json(duePracticeSteps(stores.practiceReviewStore, stores.chatStore, Date.now(), stores.syncStore));
	} catch (error) {
		console.error("[practice] due list failed:", error);
		return Response.json({ error: "The practice data could not be read." }, { status: 500 });
	}
}
