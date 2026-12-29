/**
 * Spaced practice on this phone (ADR 0005, slice S8): the review ledger, the
 * strength rings, the due list and the start of a practice from plan steps. The
 * rules are those of the desktop (packages/server/src/server/practice.ts). All
 * lines have the family ids, as the ledger of the sync needs them.
 */
import { startStepPractice } from "lh-solo-engine";
import { replayLedger, type PracticeEvent } from "@orbitutor/core/practice-ledger";
import {
	dueLessonIds,
	dueStepViews,
	type DueLesson,
	type PracticeDueResponse,
} from "@orbitutor/core/practice-due";
import { parsePracticeSource } from "@orbitutor/core/practice-source";
import { lessonStepViews, type PracticeStepsResponse } from "@orbitutor/core/practice-steps";
import type { SyncFamily, SyncVersion } from "@orbitutor/core/sync/index";

import { resolveSettings, type ChatRecord } from "@/lib/shared";
import type { LocalStore } from "@/store/local-store";
import { syncRules } from "@/store/sync-rules";

import { phoneChats } from "./phone-chats";
import { mustRead } from "./phone-folders";
import { shownGraph } from "./shown-graph";
import { SoloRefusal, type SoloCode } from "./solo-refusal";

type PracticeStores = Pick<LocalStore, "chats" | "db" | "graph" | "settings" | "sync">;

/** The answers of `startStepPractice` that are not a new session. */
const START_REFUSALS: Record<number, SoloCode> = { 404: "lessonGone", 409: "stepGone" };

export type PhonePractice = ReturnType<typeof createPhonePractice>;

export function createPhonePractice(store: PracticeStores, now: () => number = Date.now) {
	const { chats, sync } = store;
	const ledger = sync.practice;

	/** The lines that the ledger needs for one lesson or one practice session. */
	function newLines(events: readonly PracticeEvent[], record: ChatRecord): PracticeEvent[] {
		const { newCompletedLines, newFamily, newReviewLines } = syncRules();
		// The rules read only the kind, the plan, the source and the messages of a version.
		const family = newFamily(record.conflictOf ?? record.id, [record as unknown as SyncVersion]);
		const context = { now: now(), device: undefined };
		return [
			...newCompletedLines(events, family, context),
			...newReviewLines(events, family, { ...context, familyIdOf: sync.families.familyIds() }),
		];
	}

	/** The one-time read of the lessons that are older than the ledger (ADR 0003). */
	function backfill(events: readonly PracticeEvent[]): void {
		const added: PracticeEvent[] = [];
		for (const { id } of chats.listChats()) {
			if (!chats.isPhoneLesson(id)) continue;
			try {
				const record = chats.getChat(id);
				if (record) added.push(...newLines([...events, ...added], record));
			} catch (error) {
				console.warn("practice: the first read skipped a lesson", error);
			}
		}
		added.push({ type: "backfill", version: 1, at: new Date(now()).toISOString() });
		ledger.appendEvents(added);
	}

	/** The steps with their state. A line from another device does not count while its lesson is deleted. */
	function states() {
		const events = ledger.readEvents();
		if (!events.some((e) => e.type === "backfill")) {
			try {
				backfill(events);
			} catch (error) {
				console.warn("practice: the first read is not saved", error); // the next read tries again
			}
		}
		const families = new Map<string, SyncFamily | undefined>();
		const familyOf = (id: string) => {
			if (!families.has(id)) {
				const read = sync.families.read(id);
				families.set(id, read.state === "ok" ? read.family : undefined);
			}
			return families.get(id);
		};
		return replayLedger(syncRules().countedEvents(ledger.readEvents(), familyOf));
	}

	/** A practice request that fails has a text for the learner. */
	function refusing<T>(code: SoloCode, read: () => T): T {
		try {
			return read();
		} catch (error) {
			if (error instanceof SoloRefusal) throw error;
			console.warn("practice: the request failed", error);
			throw new SoloRefusal(code, error);
		}
	}

	return {
		/**
		 * After each turn: the steps that the lesson moved past, and the results of a
		 * practice. A fault here never stops the lesson. The next turn writes the
		 * missing lines.
		 */
		recordTurn(id: string): void {
			try {
				const record = chats.getChat(id);
				const lines = record ? newLines(ledger.readEvents(), record) : [];
				if (lines.length > 0) ledger.appendEvents(lines);
			} catch (error) {
				console.warn("practice: the results of a turn are not saved", error);
			}
		},

		/** The complete steps of a lesson, for the rings. */
		steps: (lessonChatId: string): PracticeStepsResponse =>
			refusing("practiceRead", () => {
				if (!chats.isPhoneLesson(lessonChatId)) throw new SoloRefusal("lessonGone");
				const record = chats.getChat(lessonChatId);
				if (!record) throw new SoloRefusal("lessonNewer");
				const family = record.conflictOf ?? record.id;
				return { lessonChatId, steps: lessonStepViews(family, record.tree, states(), now()) };
			}),

		/** The due steps of all lessons of this phone, the most overdue first. */
		due: (): PracticeDueResponse =>
			refusing("practiceRead", () => {
				const known = states();
				const due = new Set(dueLessonIds(known, now()));
				const lessons: DueLesson[] = [];
				const familyOf = sync.families.familyIds();
				for (const { id } of chats.listChats()) {
					if (!due.has(familyOf(id)) || !chats.isPhoneLesson(id)) continue;
					try {
						const lesson = chats.getLesson(id);
						if (!lesson) continue;
						dueStepViews(known, [lesson], now()); // a plan with a bad shape throws here
						lessons.push(lesson);
					} catch (error) {
						console.warn("practice: the due list skipped a lesson", error);
					}
				}
				return { steps: dueStepViews(known, lessons, now()) };
			}),

		/**
		 * The first completion of each step of the lessons that are here, for the study
		 * days. Null when the ledger cannot be read: then the summary has no such count.
		 */
		completions(lessonIds: ReadonlySet<string>): number[] | null {
			try {
				return [...states().values()].flatMap(({ completedAt, lessonChatId }) =>
					completedAt !== null && lessonIds.has(lessonChatId) ? [completedAt] : [],
				);
			} catch (error) {
				console.warn("practice: the study days have no count of steps", error);
				return null;
			}
		},

		/** Makes the practice session of some steps. After a failure, no session stays. */
		start(raw: unknown): { id: string; title: string } {
			const source = parsePracticeSource(raw);
			if (!source) throw new SoloRefusal("practiceStart");
			if (!chats.isPhoneLesson(source.lessonChatId)) throw new SoloRefusal("lessonGone");
			// The due list also has a lesson with broken messages, because it does not read them.
			mustRead(chats, source.lessonChatId);
			return refusing("practiceStart", () =>
				// One transaction: a half-made session must not go to the Trash of the learner.
				store.db.transaction(() => {
					const { status, body } = startStepPractice(
						{
							chatStore: { ...phoneChats(chats), deleteChat: () => false },
							graphStore: shownGraph(store),
							strong: resolveSettings(store.settings.readSettings()).models.strong ?? undefined,
						},
						source,
					);
					if (status !== 200) throw new SoloRefusal(START_REFUSALS[status] ?? "practiceStart");
					return body as { id: string; title: string };
				}),
			);
		},
	};
}
