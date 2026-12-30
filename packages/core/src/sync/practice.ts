/**
 * The review ledger in a sync (ADR 0005, section 6). A phone sends no ledger
 * lines. The computer reads the results from the synced sessions, as it does
 * after its own turns. All lines use the family id of the lesson and of the
 * practice session. Pure functions with no clock.
 */
import { GRADE_RANK, parsePracticeEvent, stepCompletions, stepKey, type CompletedEvent, type PracticeEvent, type ReviewEvent } from "../practice-ledger.ts";
import { parsePracticeSource, sessionStepGrades } from "../practice-source.ts";
import { cutToBudget, Intake } from "./budget.ts";
import { isTimeText } from "./checks.ts";
import { canonicalJson, hashOfSet } from "./hash.ts";
import { isMessageId } from "./ids.ts";
import { BUDGETS, SYNC_LIMITS } from "./limits.ts";
import { SyncRefusal, type SyncFamily } from "./types.ts";

export interface PracticeContext {
	/** This device's clock. A result in the future waits for a later sync. */
	now: number;
	/** The device that sent the lesson or the session. Undefined for one of this device. */
	device: string | undefined;
	/** Only the results of the messages of this device. The messages of another device have the mark `received`. */
	ownOnly?: boolean;
	/** The family of a lesson record id. A copy has the family of its lesson. */
	familyIdOf: (recordId: string) => string;
}

const isPast = (at: number | null, now: number): at is number => at !== null && at >= 0 && at <= now;

/**
 * The review lines that the ledger needs for a practice session. All versions
 * of the session are one review for each step: the lowest grade at the first
 * time. A known result gives no line.
 */
export function newReviewLines(ledger: readonly PracticeEvent[], family: SyncFamily, { now, device, familyIdOf, ownOnly }: PracticeContext): ReviewEvent[] {
	const results = new Map<string, { lesson: string; stepId: string; grade: ReviewEvent["grade"]; at: number }>();
	for (const version of family.versions) {
		const source = version.kind === "practice" ? parsePracticeSource(version.practiceSource) : null;
		if (!source) continue;
		const lesson = familyIdOf(source.lessonChatId);
		for (const { stepId, grade, at } of sessionStepGrades(source.stepIds, version.messages, Number.NaN, ownOnly)) {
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

/**
 * The lines for the completed steps of a synced lesson. Each step of a family is
 * complete one time. A line from another device does not replace one of this device.
 */
export function newCompletedLines(ledger: readonly PracticeEvent[], family: SyncFamily, { now, device, ownOnly }: Omit<PracticeContext, "familyIdOf">): CompletedEvent[] {
	const first = new Map<string, number>();
	for (const { kind, tree, messages } of family.versions) {
		if (kind === "practice" || !tree) continue;
		for (const { stepId, at } of stepCompletions(tree, messages, ownOnly)) if (isPast(at, now)) first.set(stepId, Math.min(first.get(stepId) ?? at, at));
	}
	const known = new Set(ledger.flatMap((e) => (e.type === "completed" && e.lessonChatId === family.id && (device !== undefined || e.device === undefined) ? [e.stepId] : [])));
	return [...first]
		.filter(([stepId]) => !known.has(stepId) && (device === undefined || stepId.length <= SYNC_LIMITS.nameChars))
		.map(([stepId, at]) => ({ type: "completed", lessonChatId: family.id, stepId, at: new Date(at).toISOString(), ...(device ? { device } : {}) }));
}

/** Without the lines from another device whose lesson or session is deleted here. After "Restore" they count again. */
export function countedEvents(events: readonly PracticeEvent[], familyOf: (id: string) => Pick<SyncFamily, "versions"> | undefined): PracticeEvent[] {
	return events.filter((e) => e.type === "backfill" || e.device === undefined || familyOf(e.type === "review" ? e.practiceChatId : e.lessonChatId)?.versions.length !== 0);
}

// ─── The ledger that a computer sends ────────────────────────────────────────

/** The mark of a line from a phone, as it travels. A phone never learns the id of another phone. */
const A_PHONE = "phone";
type WireEvent = CompletedEvent | ReviewEvent;

/** A line of the ledger with the mark of `budget.ts`. */
const fromDevice = (event: PracticeEvent) => ({ event, ...(event.type === "backfill" || event.device === undefined ? {} : { carrier: event.device }) });
const fromComputer = (event: PracticeEvent) => {
	if (event.type === "backfill" || event.carrier === undefined) return { event };
	return { event, carrier: event.carrier, ...(event.device === undefined ? {} : { relayed: true as const }) };
};

/** What a computer sends. The lines of the learner on this computer come first when the list is too long. */
export const wireLedger = (events: readonly PracticeEvent[]): WireEvent[] => cutToBudget(events.map(fromDevice), BUDGETS.ledger).items.flatMap(({ event }) => withoutIds(event));

const withoutIds = (event: PracticeEvent): WireEvent[] => {
	if (event.type === "backfill") return [];
	const { device, carrier: _carrier, ...line } = event;
	return [{ ...line, ...(device === undefined ? {} : { device: A_PHONE }) } as WireEvent];
};

/** The hash of the lines that a computer sends. The order does not matter. */
export const ledgerHash = (lines: readonly WireEvent[]): string => hashOfSet(lines.map(canonicalJson));

/** The ledger lines that a phone gets from a computer. A bad line and a line in the future do not count. */
export function parseLedger(raw: unknown, now: number): WireEvent[] {
	if (!Array.isArray(raw)) throw new SyncRefusal("shape");
	if (raw.length > SYNC_LIMITS.graphLines) throw new SyncRefusal("too-many");
	return raw.flatMap((line) => {
		const event = parsePracticeEvent(line);
		// The mark of the backfill is only for the ledger that has it.
		if (!event || event.type === "backfill" || !isTimeText(event.at) || !isPast(Date.parse(event.at), now)) return [];
		if (!isMessageId(event.lessonChatId) || event.stepId.length > SYNC_LIMITS.nameChars) return [];
		return event.type === "review" && !isMessageId(event.practiceChatId) ? [] : withoutIds(event);
	});
}

/** The lines of the computer that the phone does not have. The phone adds them to its ledger. `carrier` is the id of the computer. */
export function newLedgerLines(mine: readonly PracticeEvent[], theirs: readonly WireEvent[], carrier: string): PracticeEvent[] {
	const keyOf = (event: PracticeEvent) => canonicalJson({ ...event, device: undefined, carrier: undefined });
	const known = new Set(mine.map(keyOf));
	const intake = new Intake(() => mine.map(fromComputer), BUDGETS.ledger, carrier);
	return theirs.flatMap((event) => {
		const key = keyOf(event);
		const line = { ...event, carrier };
		if (known.has(key) || !intake.take(fromComputer(line))) return [];
		known.add(key);
		return [line];
	});
}
