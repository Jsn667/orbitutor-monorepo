/**
 * The study summary of slice L6 (docs/practice/PLAN.md 4.9) for the top of
 * the Practice tab: `GET /api/study/summary?tz=<IANA>` on the paired
 * computer, through the gateway allow list. The body is checked, so a bad
 * body is a clear error and never a crash. A server error says that the
 * computer could not read the days. An older computer (no route on
 * its allow list: 403, or no route: 404) asks for an update.
 */
import { parseStudySummary as parseCoreSummary } from "@orbitutor/core/study-parse";
import type { StudySummary } from "@orbitutor/core/study-summary";

import { failure } from "./sessions";
import { phoneRefusal, UserFacingError, userMessage } from "./user-error";

export const STUDY_UPDATE_NEEDED = userMessage(
	"Update OrbiTutor on your computer to see your study days.",
);
export const STUDY_BODY_NOT_VALID = userMessage("The computer sent study days that are not valid.");
export const STUDY_SERVER_ERROR = userMessage(
	"The computer could not read your study days. Try again.",
);

/** The IANA time zone name of this phone, or "" (the computer then uses UTC and says so). */
export function deviceTimeZone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
	} catch {
		return "";
	}
}

/** Check a `GET /api/study/summary` body (core's check, the same as the desktop's). A bad body throws. */
export function parseStudySummary(body: unknown): StudySummary {
	const summary = parseCoreSummary(body);
	if (!summary) throw new UserFacingError(STUDY_BODY_NOT_VALID);
	return summary;
}

/** Read the summary in the time zone of this phone. */
export async function readStudySummary(
	fetchImpl: typeof fetch,
	timeZone: string = deviceTimeZone(),
): Promise<StudySummary> {
	const res = await fetchImpl(`/api/study/summary?tz=${encodeURIComponent(timeZone)}`);
	if (res.status === 403 || res.status === 404) throw new UserFacingError(STUDY_UPDATE_NEEDED);
	if (!res.ok) {
		const error = await failure(res);
		// 502 keeps the shared text (the computer is not ready); other 5xx: the computer failed to read.
		// Lessons on this phone have their own texts.
		if (res.status >= 500 && res.status !== 502 && !phoneRefusal(error))
			throw new UserFacingError(STUDY_SERVER_ERROR);
		throw error;
	}
	return parseStudySummary(await res.json());
}
