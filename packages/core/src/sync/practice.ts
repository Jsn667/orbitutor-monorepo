/**
 * The review ledger in a sync (ADR 0005, section 6). A phone sends no ledger
 * lines. The computer reads the results from the synced sessions, as it does
 * after its own turns. All lines use the family id of the lesson and of the
 * practice session. Pure functions with no clock.
 */
import { GRADE_RANK, parsePracticeEvent, stepCompletions, stepKey, type CompletedEvent, type PracticeEvent, type ReviewEvent } from "../practice-ledger.ts";
import { parsePracticeSource, sessionStepGrades } from "../practice-source.ts";
import { canonicalJson } from "./hash.ts";
import { isMessageId } from "./ids.ts";
import { SYNC_LIMITS } from "./limits.ts";
import { SyncRefusal, type SyncFamily } from "./types.ts";

export interface PracticeContext {
	/** This device's clock. A result in the future waits for a later sync. */
	now: number;
	/** The device that sent the session. Absent for a session of this device. */
	device?: string;
	/** The family of a lesson record id. A copy has the family of its lesson. */
	familyIdOf: (recordId: string) => string;
}

const isPast = (at: number | null, now: number): at is number => at !== null && at >= 0 && at <= now;

/**
 * The review lines that the ledger needs for a practice session. All versions
 * of the session are one review for each step: the lowest grade at the first
 * time. A known result gives no line.
 */
export function newReviewLines(ledger: readonly PracticeEvent[], family: SyncFamily, { now, device, familyIdOf }: PracticeContext): ReviewEvent[] {
	const results = new Map<string, { lesson: string; stepId: string; grade: ReviewEvent["grade"]; at: number }>();
	for (const version of family.versions) {
		const source = version.kind === "practice" ? parsePracticeSource(version.practiceSource) : null;
		if (!source) continue;
		const lesson = familyIdOf(source.lessonChatId);
		for (const { stepId, grade, at } of sessionStepGrades(source.stepIds, version.messages, Number.NaN)) {
			if (!isPast(at, now)) continue;
			const key = stepKey(lesson, stepId);
			const known = results.get(key);
			results.set(key, {
				lesson,
				stepId,
				grade: known && GRADE_RANK[known.grade] < GRADE_RANK[grade] ? known.grade : grade,
				at: Math.min(known?.at ?? at, at),
			});
		}
	}
	const lines: ReviewEvent[] = [];
	for (const { lesson, stepId, grade, at } of results.values()) {
		const same = ledger.filter((e): e is ReviewEvent => e.type === "review" && e.practiceChatId === family.id && e.stepId === stepId && e.lessonChatId === lesson);
		if (same.some((e) => GRADE_RANK[e.grade] <= GRADE_RANK[grade]) && same.some((e) => Date.parse(e.at) <= at)) continue;
		lines.push({ type: "review", lessonChatId: lesson, stepId, practiceChatId: family.id, grade, at: new Date(at).toISOString(), ...(device ? { device } : {}) });
	}
	return lines;
}

/** The lines for the completed steps of a synced lesson. Each step of a family is complete one time. */
export function newCompletedLines(ledger: readonly PracticeEvent[], family: SyncFamily, now: number): CompletedEvent[] {
	const first = new Map<string, number>();
	for (const { kind, tree, messages } of family.versions) {
		if (kind === "practice" || !tree) continue;
		for (const { stepId, at } of stepCompletions(tree, messages)) if (isPast(at, now)) first.set(stepId, Math.min(first.get(stepId) ?? at, at));
	}
	const known = new Set(ledger.flatMap((e) => (e.type === "completed" && e.lessonChatId === family.id ? [e.stepId] : [])));
	return [...first].filter(([stepId]) => !known.has(stepId)).map(([stepId, at]) => ({ type: "completed", lessonChatId: family.id, stepId, at: new Date(at).toISOString() }));
}

/** Without the results of a deleted session that came from another device. After "Restore" they count again. */
export function countedEvents(events: readonly PracticeEvent[], familyOf: (id: string) => Pick<SyncFamily, "versions"> | undefined): PracticeEvent[] {
	return events.filter((e) => e.type !== "review" || e.device === undefined || familyOf(e.practiceChatId)?.versions.length !== 0);
}

/** The ledger lines that a phone gets from a computer. A bad line and a line in the future do not count. */
export function parseLedger(raw: unknown, now: number): PracticeEvent[] {
	if (!Array.isArray(raw)) throw new SyncRefusal("shape");
	if (raw.length > SYNC_LIMITS.graphLines) throw new SyncRefusal("too-many");
	return raw.flatMap((line) => {
		const event = parsePracticeEvent(line);
		// The mark of the backfill is only for the ledger that has it.
		if (!event || event.type === "backfill" || !isPast(Date.parse(event.at), now)) return [];
		if (!isMessageId(event.lessonChatId) || event.stepId.length > SYNC_LIMITS.nameChars) return [];
		return event.type === "review" && !isMessageId(event.practiceChatId) ? [] : [event];
	});
}

/** The lines of the computer that the phone does not have. The phone adds them to its own ledger. */
export function newLedgerLines(mine: readonly PracticeEvent[], theirs: readonly PracticeEvent[]): PracticeEvent[] {
	const keyOf = (event: PracticeEvent) => canonicalJson({ ...event, device: undefined });
	const known = new Set(mine.map(keyOf));
	return theirs.filter((event) => {
		const key = keyOf(event);
		return !known.has(key) && known.add(key);
	});
}
