/**
 * PracticeReviewStore — the hosted Postgres adapter (slice L1, ADR 0003):
 * the review ledger as the table `practice_reviews`, one row for each event
 * in append order (`seq`). Same semantics as the desktop file
 * (packages/server/src/store/practice-reviews.ts): reads give the valid
 * events in write order, a broken row is skipped and logged, appends keep
 * their order. Reads come from the in-memory snapshot; each append updates
 * it and enqueues one ordered write.
 */
import type pg from "pg";
import type { PracticeReviewStore } from "@orbitutor/core/ports";
import { parseLedgerText, parsePracticeEvent, serializePracticeEvent, type PracticeEvent } from "@orbitutor/core/practice-ledger";
import type { Stores } from "../active-stores.ts";
import type { AdapterContext, PgAdapterModule } from "./types.ts";

export interface PracticeReviewsSnapshot {
	/** The `json` text of each row, in `seq` order. */
	lines: string[];
}

/** The queue write that appends `events` in order (exported for tests). */
export function practiceReviewInsert(userId: string, events: readonly PracticeEvent[]): (client: pg.PoolClient) => Promise<void> {
	const rows = events.map((event) => [event.type, event.type === "backfill" ? null : event.lessonChatId, serializePracticeEvent(event)] as const);
	return async (client) => {
		for (const [type, lessonChatId, json] of rows) {
			await client.query("INSERT INTO practice_reviews (user_id, type, lesson_chat_id, json) VALUES ($1, $2, $3, $4::json)", [userId, type, lessonChatId, json]);
		}
	};
}

async function load(client: pg.PoolClient, userId: string): Promise<PracticeReviewsSnapshot> {
	const { rows } = await client.query<{ json: string }>("SELECT json::text AS json FROM practice_reviews WHERE user_id = $1 ORDER BY seq", [userId]);
	return { lines: rows.map((row) => row.json) };
}

export function createPgPracticeReviewStore(snapshot: PracticeReviewsSnapshot, ctx: AdapterContext): PracticeReviewStore {
	const { userId, queue } = ctx;
	const { events: loaded, brokenLines } = parseLedgerText(snapshot.lines.join("\n"));
	if (brokenLines > 0) console.warn(`[practice] skipped ${brokenLines} broken row(s) in practice_reviews for user ${userId}`);
	const events: PracticeEvent[] = loaded;
	return {
		readEvents: () => events.map((event) => ({ ...event })),
		appendEvents(more) {
			const valid = more.map((event) => parsePracticeEvent(event));
			if (valid.some((event) => event === null)) throw new Error("A practice event is not valid.");
			if (valid.length === 0) return;
			queue.enqueue(practiceReviewInsert(userId, valid as PracticeEvent[]));
			events.push(...(valid as PracticeEvent[]));
		},
	};
}

export const pgPracticeReviewsModule: PgAdapterModule<Pick<Stores, "practiceReviewStore">, PracticeReviewsSnapshot> = {
	load,
	create(snapshot, ctx) {
		return { practiceReviewStore: createPgPracticeReviewStore(snapshot, ctx) };
	},
};
