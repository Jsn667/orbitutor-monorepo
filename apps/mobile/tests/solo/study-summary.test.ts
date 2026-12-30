/**
 * Slice L6 in solo mode (not released): the phone answers
 * `GET /api/study/summary` from its own store with the same core fold as
 * the desktop, so the Practice tab is the same in both modes.
 */
import { createLessonTurns } from "@/solo/lesson-turns";
import { createLocalFetch } from "@/solo/local-fetch";
import { parseStudySummary, readStudySummary } from "@/lib/study-api";
import { describeError } from "@/lib/user-error";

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
		stepsComplete: 0,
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

const lessonOfToday = (...ids: string[]) => {
	const { id } = store.chats.createChat("Mine");
	store.chats.saveMessages(
		id,
		ids.map((m) => ({ id: m, role: "user", content: "hi", timestamp: Date.now() })) as never,
	);
	return id;
};
const todayCount = async () => {
	const { calendar, today } = await readStudySummary(localFetch(), "UTC");
	return calendar.days.find(({ date }) => date === today)!.count;
};

it.each(["x", "null", "[]", "3", "{}"])(
	"skips a message with the text %s, and counts the rest",
	async (text) => {
		const id = lessonOfToday("a", "b", "c");
		lessonOfToday("d");
		store.db.run("UPDATE messages SET json = ? WHERE chat_id = ? AND seq = 1", text, id);
		expect(await todayCount()).toBe(3);
		expect(store.db.all("SELECT 1 FROM messages WHERE json = ?", text)).toHaveLength(1);
	},
);

it("counts a lesson whose other parts cannot be read", async () => {
	const id = lessonOfToday("a");
	store.db.run("UPDATE chats SET tree_json = 'x', extra_json = 'x' WHERE id = ?", id);
	expect(await todayCount()).toBe(1);
});

it("does not count a lesson of a newer app", async () => {
	const id = lessonOfToday("a");
	lessonOfToday("b");
	store.db.run("UPDATE chats SET version = 99 WHERE id = ?", id);
	expect(await todayCount()).toBe(1);
});

it("a fault of the store is an error of the phone, and not zero days", async () => {
	lessonOfToday("a");
	const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
	const fetch = localFetch();
	jest.spyOn(store.db, "all").mockImplementation(() => {
		throw new Error("disk I/O error");
	});
	const error = await readStudySummary(fetch, "UTC").catch((e: unknown) => e);
	expect(describeError(error)).toBe("The phone could not read your study days. Try again.");
	expect(warn).toHaveBeenCalled();
});
