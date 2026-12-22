/**
 * GET /api/study/summary?tz=<IANA> (slice L6): the route uses the time zone
 * of the request for the day boundary, and it reads the kind of each chat
 * from the store, so a practice session counts as a practice session.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { LhMessage } from "@orbitutor/core/native-messages";
import type { StudySummary } from "@orbitutor/core/study-summary";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-study-zones-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
const { GET } = await import("#server/routes/study/summary.ts");
const { stores } = await import("../src/server/stores.ts");
beforeEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
	fs.mkdirSync(root);
	fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}\n");
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

const summary = async (query: string) => {
	const res = await GET(new Request(`http://127.0.0.1:3000/api/study/summary${query}`));
	assert.equal(res.status, 200);
	return (await res.json()) as StudySummary;
};
/** The local date "YYYY-MM-DD" of an instant, from Intl directly. */
const localDate = (at: number, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

describe("GET /api/study/summary: the time zone of the request", () => {
	it("uses the requested time zone for today", async () => {
		// UTC+14 and UTC-11 are always on different dates.
		const ahead = await summary("?tz=Pacific%2FKiritimati");
		const behind = await summary("?tz=Pacific/Pago_Pago");
		const now = Date.now();
		assert.equal(ahead.timeZone, "Pacific/Kiritimati");
		assert.equal(behind.timeZone, "Pacific/Pago_Pago");
		assert.equal(ahead.timeZoneFallback, false);
		assert.ok([localDate(now, "Pacific/Kiritimati"), localDate(now - 60_000, "Pacific/Kiritimati")].includes(ahead.today), ahead.today);
		assert.ok([localDate(now, "Pacific/Pago_Pago"), localDate(now - 60_000, "Pacific/Pago_Pago")].includes(behind.today), behind.today);
		assert.notEqual(ahead.today, behind.today);
	});

	it("puts a message from 20 hours ago on today in one zone and on yesterday in another", async () => {
		// Kiritimati is 25 hours ahead of Pago Pago. A message 20 hours old is on the local today in
		// exactly the zones where the local time is now at 20:00 or later.
		const at = Date.now() - 20 * 3_600_000;
		const chat = stores.chatStore.createChat("Tides");
		stores.chatStore.saveMessages(chat.id, [{ id: "u1", role: "user", content: "hi", timestamp: at } as unknown as LhMessage]);
		for (const tz of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC"]) {
			const s = await summary(`?tz=${encodeURIComponent(tz)}`);
			const expected = localDate(at, tz) === s.today;
			assert.equal(s.studiedToday, expected, tz);
			assert.equal(s.streak, 1, tz);
		}
	});
});

describe("GET /api/study/summary: practice sessions from the store", () => {
	it("counts a practice session and its solved problem, not a lesson", async () => {
		const now = Date.now();
		const chat = stores.chatStore.createChat("Practice", "practice");
		stores.chatStore.saveMessages(chat.id, [
			{
				id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "conclude", arguments: { outcome: "solved" } }],
				api: "x", provider: "x", model: "x", usage: {}, stopReason: "toolUse", timestamp: now - 2,
			} as unknown as LhMessage,
			{ id: "r1", role: "toolResult", toolCallId: "c1", toolName: "conclude", content: [], isError: false, timestamp: now - 1 } as unknown as LhMessage,
			// A learner message in a practice session is no study by itself.
			{ id: "u1", role: "user", content: "x", timestamp: now } as unknown as LhMessage,
		]);
		const s = await summary("?tz=UTC");
		assert.deepEqual(s.counts.total, { lessonsStarted: 0, practiceSessions: 1, problemsSolved: 1, stepsComplete: 0 });
		assert.deepEqual(s.counts.week, { lessonsStarted: 0, practiceSessions: 1, problemsSolved: 1, stepsComplete: 0 });
		assert.equal(s.studiedToday, true);
	});
});
