/**
 * GET /api/study/summary?tz=<IANA> (slice L6): the streak, the month
 * calendar and the counts from the chat store, in the learner's time zone.
 * A time zone that is not valid falls back to UTC and says so.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { LhMessage } from "@orbitutor/core/native-messages";
import type { StudySummary } from "@orbitutor/core/study-summary";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-summary-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
const { GET } = await import("#server/routes/study/summary.ts");
const { stores } = await import("../src/server/stores.ts");
const { PATHS } = await import("../src/config.ts");
const { PRACTICE_LEDGER_FILE } = await import("#server/store/practice-reviews.ts");
beforeEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
	fs.mkdirSync(root);
	fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}\n");
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

const user = (id: string, at: number) => ({ id, role: "user", content: "hi", timestamp: at }) as unknown as LhMessage;
const summary = async (query: string) => {
	const res = await GET(new Request(`http://127.0.0.1:3000/api/study/summary${query}`));
	assert.equal(res.status, 200);
	return (await res.json()) as StudySummary;
};

describe("GET /api/study/summary", () => {
	it("gives a calm, empty summary with no sessions", async () => {
		const s = await summary("?tz=Europe/Berlin");
		assert.equal(s.streak, 0);
		assert.equal(s.timeZone, "Europe/Berlin");
		assert.equal(s.timeZoneFallback, false);
		assert.equal(s.counts.total.lessonsStarted, 0);
		assert.ok(s.calendar.days.length >= 28);
	});

	it("counts a lesson message from today", async () => {
		const chat = stores.chatStore.createChat("Fractions");
		stores.chatStore.saveMessages(chat.id, [user("u1", Date.now())]);
		const s = await summary("?tz=UTC");
		assert.equal(s.streak, 1);
		assert.equal(s.studiedToday, true);
		assert.equal(s.counts.week.lessonsStarted, 1);
	});

	it("falls back to UTC and says so for a time zone that is not valid", async () => {
		const s = await summary("?tz=Not%2FA_Zone");
		assert.equal(s.timeZone, "UTC");
		assert.equal(s.timeZoneFallback, true);
	});

	it("falls back to UTC and says so with no time zone", async () => {
		const s = await summary("");
		assert.equal(s.timeZone, "UTC");
		assert.equal(s.timeZoneFallback, true);
	});

	it("skips a chat file that is not valid JSON and keeps the others", async () => {
		const chat = stores.chatStore.createChat("Good");
		stores.chatStore.saveMessages(chat.id, [user("u1", Date.now())]);
		fs.writeFileSync(path.join(PATHS.chats, "chat_broken.json"), "{ not json");
		const s = await summary("?tz=UTC");
		assert.equal(s.counts.total.lessonsStarted, 1);
	});

	it("reads a chat record again only when the chat changed", async () => {
		const a = stores.chatStore.createChat("A");
		stores.chatStore.saveMessages(a.id, [user("u1", Date.now())]);
		const b = stores.chatStore.createChat("B");
		stores.chatStore.saveMessages(b.id, [user("u2", Date.now())]);
		const original = stores.chatStore.getChat.bind(stores.chatStore);
		const reads: string[] = [];
		stores.chatStore.getChat = (id: string) => { reads.push(id); return original(id); };
		try {
			await summary("?tz=UTC");
			assert.deepEqual(new Set(reads), new Set([a.id, b.id]));
			reads.length = 0;
			assert.equal((await summary("?tz=Europe/Berlin")).counts.total.lessonsStarted, 2);
			assert.deepEqual(reads, [], "no chat changed: no record read");
			await new Promise((r) => setTimeout(r, 5));
			stores.chatStore.saveMessages(b.id, [user("u2", Date.now()), user("u3", Date.now())]);
			const s = await summary("?tz=UTC");
			assert.deepEqual(reads, [b.id], "only the changed chat is read again");
			assert.equal(s.calendar.days.find((d) => d.date === s.today)?.count, 3);
		} finally {
			stores.chatStore.getChat = original;
		}
	});

	it("skips a chat whose messages break the reader, logs it, and keeps the others", async () => {
		const good = stores.chatStore.createChat("Good");
		stores.chatStore.saveMessages(good.id, [user("u1", Date.now())]);
		const bad = stores.chatStore.createChat("Bad");
		// A tool result whose details throw when read: the reader of that chat fails.
		const trap = { id: "r", role: "toolResult", toolCallId: "c", toolName: "quiz", isError: false, content: [], timestamp: Date.now() };
		Object.defineProperty(trap, "details", { get() { throw new Error("broken details"); }, enumerable: false });
		const original = stores.chatStore.getChat.bind(stores.chatStore);
		const logged: unknown[] = [];
		const error = console.error;
		console.error = (...args: unknown[]) => { logged.push(args); };
		stores.chatStore.getChat = (id: string) => (id === bad.id ? { ...original(id)!, messages: [trap as unknown as LhMessage] } : original(id));
		try {
			const s = await summary("?tz=UTC");
			assert.equal(s.counts.total.lessonsStarted, 1);
			assert.equal(logged.length, 1);
		} finally {
			stores.chatStore.getChat = original;
			console.error = error;
		}
	});

	it("counts steps complete from the review ledger: once each step, only of lessons that exist (slice L1)", async () => {
		const lesson = stores.chatStore.createChat("Fractions");
		const t = new Date().toISOString();
		const completed = (lessonChatId: string, stepId: string) => ({ type: "completed" as const, lessonChatId, stepId, at: t });
		stores.practiceReviewStore.appendEvents([
			{ type: "backfill", version: 1, at: t },
			completed(lesson.id, "a"),
			completed(lesson.id, "a"),
			completed(lesson.id, "b"),
			{ type: "review", lessonChatId: lesson.id, stepId: "a", practiceChatId: "p1", grade: "good", at: t },
			completed("chat_deleted", "a"),
		]);
		const s = await summary("?tz=UTC");
		assert.equal(s.counts.week.stepsComplete, 2);
		assert.equal(s.counts.total.stepsComplete, 2);
	});

	it("writes the one-time backfill of the ledger, so old lessons count", async () => {
		await summary("?tz=UTC");
		assert.match(fs.readFileSync(PRACTICE_LEDGER_FILE, "utf8"), /"type":"backfill"/);
	});

	it("counts the steps in the ledger as it is when the backfill cannot be written", async () => {
		const lesson = stores.chatStore.createChat("Fractions");
		const t = new Date().toISOString();
		stores.practiceReviewStore.appendEvents([{ type: "completed", lessonChatId: lesson.id, stepId: "a", at: t }]);
		const append = stores.practiceReviewStore.appendEvents;
		stores.practiceReviewStore.appendEvents = () => {
			throw new Error("disk full");
		};
		const logged: unknown[][] = [];
		const error = console.error;
		console.error = (...args: unknown[]) => { logged.push(args); };
		try {
			const s = await summary("?tz=UTC");
			assert.equal(s.counts.total.stepsComplete, 1);
			assert.ok(logged.some((args) => String(args[0]).includes("backfill did not run")));
		} finally {
			stores.practiceReviewStore.appendEvents = append;
			console.error = error;
		}
	});

	it("leaves steps complete out, logs it and keeps the summary, when the ledger cannot be read", async () => {
		const chat = stores.chatStore.createChat("Good");
		stores.chatStore.saveMessages(chat.id, [user("u1", Date.now())]);
		fs.mkdirSync(PRACTICE_LEDGER_FILE, { recursive: true });
		const logged: unknown[][] = [];
		const error = console.error;
		console.error = (...args: unknown[]) => { logged.push(args); };
		try {
			const s = await summary("?tz=UTC");
			assert.equal(s.counts.total.lessonsStarted, 1);
			assert.equal("stepsComplete" in s.counts.total, false);
			assert.ok(logged.some((args) => String(args[0]).includes("steps complete")));
		} finally {
			console.error = error;
		}
	});
});
