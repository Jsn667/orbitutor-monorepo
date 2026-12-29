import { foreignChatRefusal, stores } from "#server/server/index.ts";
import { lessonPracticeSteps } from "#server/server/practice.ts";

/**
 * GET /api/practice/steps?lesson=<chatId> (slice L1, docs/practice/PLAN.md
 * 5): the complete steps of one lesson's current plan, each with its
 * strength level, due time and number of practice sessions. The plan views
 * of the desktop, the web app and the phone (through the gateway) draw the
 * strength ring from it. The first call runs the one-time backfill of old
 * lessons.
 *
 * 400: no lesson id, or one that is not a chat id. 404: no such lesson (or,
 * in the web app, another user's). 500: the ledger cannot be read.
 */
const NOT_FOUND = { error: "The lesson does not exist." };

export async function GET(req: Request): Promise<Response> {
	const lessonChatId = new URL(req.url).searchParams.get("lesson");
	if (!lessonChatId || !/^[A-Za-z0-9_-]{1,200}$/.test(lessonChatId)) {
		return Response.json({ error: "The lesson id is missing or not valid." }, { status: 400 });
	}
	const foreign = foreignChatRefusal(lessonChatId, NOT_FOUND);
	if (foreign) return foreign;
	try {
		const body = lessonPracticeSteps(stores.practiceReviewStore, stores.chatStore, lessonChatId, Date.now(), stores.syncStore);
		if (!body) return Response.json(NOT_FOUND, { status: 404 });
		return Response.json(body);
	} catch (error) {
		console.error(`[practice] steps of lesson ${lessonChatId} failed:`, error);
		return Response.json({ error: "The practice data could not be read." }, { status: 500 });
	}
}
