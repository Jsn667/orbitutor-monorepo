/**
 * Slice L2 (docs/practice/PLAN.md 4.6): practice from plan steps. The phone
 * asks the computer to make the practice session (POST /api/chats with
 * `practiceSource`, through the gateway). The computer makes it only now:
 * no model call runs before the session opens. The first message waits in
 * `openingPrompts` until the session screen sends it.
 */
import { failure, isSessionId, openingPrompts, type OpeningPrompts } from "./sessions";
import { practicePrompt, type PracticeSource } from "./shared";
import { UserFacingError, userMessage } from "./user-error";

/** The text when the phone cannot reach the computer (PLAN.md 6). */
export const PRACTICE_NEEDS_COMPUTER = userMessage(
	"Practice needs your computer. Connect to it, and then try again.",
);

/** Make the practice session of `source` and return its id. Throws a
 *  SessionApiError for a refusal and a UserFacingError for a bad answer. */
export async function startStepPractice(
	fetchImpl: typeof fetch,
	source: PracticeSource,
	stepTitles: readonly string[],
	prompts: OpeningPrompts = openingPrompts,
): Promise<string> {
	const first = practicePrompt(stepTitles, source.maxProblems);
	const res = await fetchImpl("/api/chats", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ title: first, kind: "practice", practiceSource: source }),
	});
	if (!res.ok) throw await failure(res);
	const body = (await res.json().catch(() => null)) as { id?: unknown } | null;
	if (!isSessionId(body?.id))
		throw new UserFacingError(userMessage("The computer sent an invalid session."));
	prompts.put(body.id, first);
	return body.id;
}
