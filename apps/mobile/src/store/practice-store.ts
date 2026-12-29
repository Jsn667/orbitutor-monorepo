/**
 * The review ledger on the phone (ADR 0003, ADR 0005 section 6). It has the
 * lines of the learner and the lines of each computer. The phone never sends it.
 */
import { parsePracticeEvent, type PracticeEvent } from "@orbitutor/core/practice-ledger";
import type { PracticeReviewStore } from "@orbitutor/core/ports";

import type { SqlDatabase } from "./sql";
import { syncRules } from "./sync-rules";

export interface PhonePracticeStore extends PracticeReviewStore {
	/** Adds the new lines of a computer. A body with a bad shape throws `SyncRefusal`. */
	receive(raw: unknown, arrival: { carrier: string; now: number }): void;
	/** The learner removed the computer: its lines go away. */
	removeComputer(computer: string): void;
}

export function createPracticeStore(db: SqlDatabase): PhonePracticeStore {
	function readEvents(): PracticeEvent[] {
		return db
			.all<{ json: string }>("SELECT json FROM practice_events ORDER BY seq")
			.flatMap(({ json }) => {
				try {
					return parsePracticeEvent(JSON.parse(json)) ?? [];
				} catch {
					return []; // a broken line does not stop the others
				}
			});
	}
	function appendEvents(events: readonly PracticeEvent[]): void {
		db.transaction(() => {
			for (const event of events)
				db.run(
					"INSERT INTO practice_events (carrier, json) VALUES (?, ?)",
					event.type === "backfill" ? null : (event.carrier ?? null),
					JSON.stringify(event),
				);
		});
	}
	return {
		readEvents,
		appendEvents,
		receive(raw, { carrier, now }) {
			const { newLedgerLines, parseLedger } = syncRules();
			const theirs = parseLedger(raw, now);
			db.transaction(() => appendEvents(newLedgerLines(readEvents(), theirs, carrier)));
		},
		removeComputer: (computer) =>
			void db.run("DELETE FROM practice_events WHERE carrier = ?", computer),
	};
}
