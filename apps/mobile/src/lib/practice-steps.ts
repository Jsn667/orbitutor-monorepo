/**
 * Slice L1 (docs/practice/PLAN.md 4.5): the strength of each complete step
 * of one lesson, from the computer (`GET /api/practice/steps?lesson=<id>`
 * through the gateway). The phone keeps the last known data of each lesson
 * in memory. When the computer cannot be reached, the Plan sheet shows that
 * data with "Last updated …" and the error (PLAN.md 6).
 */
import { useEffect, useState } from "react";

import { failure, SessionApiError } from "./sessions";
import { parsePracticeStepsResponse, type PracticeStepView } from "./shared";
import { describeError, UserFacingError, userMessage, type UserMessage } from "./user-error";

const BAD_BODY = userMessage(
	"The computer sent step data that the phone cannot read. Update OrbiTutor on the computer.",
);

/** The complete steps of lesson `lessonChatId`. Throws a SessionApiError for
 *  a refusal and a UserFacingError for a body that is not valid. */
export async function readPracticeSteps(
	fetchImpl: typeof fetch,
	lessonChatId: string,
): Promise<PracticeStepView[]> {
	const res = await fetchImpl(`/api/practice/steps?lesson=${encodeURIComponent(lessonChatId)}`);
	if (!res.ok) throw await failure(res);
	const body = parsePracticeStepsResponse(await res.json().catch(() => null));
	if (!body || body.lessonChatId !== lessonChatId) throw new UserFacingError(BAD_BODY);
	return body.steps;
}

export interface StepStrength {
	/** The complete steps by step id (the last known data after a failure). */
	views: ReadonlyMap<string, PracticeStepView>;
	/** Epoch ms of the read that gave `views`; null when nothing is known. */
	updatedAt: number | null;
	/** Why the last read failed; null after a good read. */
	error: UserMessage | null;
	/** The lesson does not exist anymore. */
	deleted?: boolean;
	/** Epoch ms of this read (good or not): the "now" of the due texts. */
	checkedAt: number;
}

/** An older computer also answers 404, for the route. Only this text means
 *  that the lesson is gone (packages/server/src/routes/practice/steps.ts). A
 *  lesson of this phone has its own code (src/solo/phone-practice.ts). */
function isLessonDeleted(error: unknown): boolean {
	return (
		error instanceof SessionApiError &&
		((error.status === 404 && error.message === "The lesson does not exist.") ||
			error.message === "solo:lessonGone")
	);
}

const lastKnown = new Map<
	string,
	{ views: ReadonlyMap<string, PracticeStepView>; updatedAt: number }
>();

/** Forget the last known data (tests). A new pairing does not need it:
 *  lesson ids are random, so another computer's data matches no lesson. */
export function clearLastKnownSteps(): void {
	lastKnown.clear();
}

/** One read. Never throws: a failure gives the last known data and the error. */
export async function loadStepStrength(
	fetchImpl: typeof fetch,
	lessonChatId: string,
	now: number = Date.now(),
): Promise<StepStrength> {
	try {
		const steps = await readPracticeSteps(fetchImpl, lessonChatId);
		const known = { views: new Map(steps.map((s) => [s.stepId, s])), updatedAt: now };
		lastKnown.set(lessonChatId, known);
		return { ...known, error: null, checkedAt: now };
	} catch (error) {
		const known = lastKnown.get(lessonChatId);
		return {
			views: known?.views ?? new Map(),
			updatedAt: known?.updatedAt ?? null,
			error: describeError(error),
			...(isLessonDeleted(error) ? { deleted: true } : {}),
			checkedAt: now,
		};
	}
}

/** "Last updated 10:42." in the phone's time format, with the date
 *  ("Last updated Dec 1, 10:42.") when the read was not on the day of `now`. */
export function lastUpdatedText(updatedAt: number, now: number = updatedAt): string {
	const read = new Date(updatedAt);
	const time = read.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
	if (read.toDateString() === new Date(now).toDateString()) return `Last updated ${time}.`;
	const date = read.toLocaleDateString([], { month: "short", day: "numeric" });
	return `Last updated ${date}, ${time}.`;
}

/** The step strengths of the lesson while the Plan sheet is open. Reads each
 *  time the sheet opens. No fetch or no lesson id: no read (null). */
export function useStepStrength(
	fetchImpl: typeof fetch | null,
	lessonChatId: string | undefined,
	open: boolean,
): StepStrength | null {
	// Kept with its lesson id: another lesson's data never shows.
	const [read, setRead] = useState<{ id: string; strength: StepStrength } | null>(null);
	useEffect(() => {
		if (!open || !fetchImpl || !lessonChatId) return;
		let live = true;
		void loadStepStrength(fetchImpl, lessonChatId).then((strength) => {
			if (live) setRead({ id: lessonChatId, strength });
		});
		return () => {
			live = false;
		};
	}, [fetchImpl, lessonChatId, open]);
	return read && read.id === lessonChatId ? read.strength : null;
}
