/**
 * Slice L6 in solo mode (not released): the phone answers
 * `GET /api/study/summary` from its own store with the same core fold as
 * the desktop, so the Practice tab is the same in both modes.
 */
import { createLessonTurns } from "@/solo/lesson-turns";
import { createLocalFetch } from "@/solo/local-fetch";
import { parseStudySummary, readStudySummary } from "@/lib/study-api";

import { makeTestStore } from "../helpers/local-store";
import { scriptedEngine } from "../helpers/scripted-engine";

let store: ReturnType<typeof makeTestStore>;
beforeEach(() => {
	store = makeTestStore();
	jest.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
	jest.restoreAllMocks();
	store.close();
});

function localFetch() {
	const script = scriptedEngine([]);
	const turns = createLessonTurns({
		store,
		openEngine: async () => script.engine,
		updateFlushMs: 1,
	});
	return createLocalFetch(store, turns);
}

it("gives an empty, calm summary with no sessions", async () => {
	const summary = await readStudySummary(localFetch(), "Europe/Berlin");
	expect(summary.streak).toBe(0);
	expect(summary.timeZone).toBe("Europe/Berlin");
	expect(summary.timeZoneFallback).toBe(false);
	expect(summary.counts.total).toEqual({
		lessonsStarted: 0,
		practiceSessions: 0,
		problemsSolved: 0,
	});
});

it("counts a lesson message from today", async () => {
	const fetch = localFetch();
	const created = await fetch("/api/chats", {
		method: "POST",
		body: JSON.stringify({ title: "The tides" }),
	});
	const { id } = (await created.json()) as { id: string };
	store.chats.saveMessages(id, [
		{ id: "u1", role: "user", content: "hi", timestamp: Date.now() } as never,
	]);
	const summary = await readStudySummary(fetch, "UTC");
	expect(summary.streak).toBe(1);
	expect(summary.studiedToday).toBe(true);
	expect(summary.counts.week.lessonsStarted).toBe(1);
});

it("falls back to UTC and says so for a time zone that is not valid", async () => {
	const res = await localFetch()("/api/study/summary?tz=Not%2FA_Zone");
	const summary = parseStudySummary(await res.json());
	expect(summary.timeZone).toBe("UTC");
	expect(summary.timeZoneFallback).toBe(true);
});
