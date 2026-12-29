/**
 * Slice L6: the phone reads the study summary from the computer
 * (`GET /api/study/summary?tz=`). A bad body or an older computer gives a
 * clear message, never raw server text.
 */
import {
	STUDY_BODY_NOT_VALID,
	STUDY_UPDATE_NEEDED,
	parseStudySummary,
	readStudySummary,
} from "@/lib/study-api";
import { describeError } from "@/lib/user-error";

function summary(over: Record<string, unknown> = {}) {
	return {
		timeZone: "Europe/Berlin",
		timeZoneFallback: false,
		today: "2026-12-21",
		streak: 3,
		studiedToday: true,
		restDaysLeft: 1,
		restDaysPerWeek: 2,
		studyDays: 9,
		calendar: {
			month: "2026-12",
			leadingBlanks: 1,
			days: [{ date: "2026-12-01", count: 2, shade: 1, future: false }],
		},
		counts: {
			week: { lessonsStarted: 1, practiceSessions: 2, problemsSolved: 3 },
			total: { lessonsStarted: 4, practiceSessions: 5, problemsSolved: 6 },
		},
		...over,
	};
}

const answer = (body: unknown, status = 200) =>
	jest.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("readStudySummary", () => {
	it("sends the time zone and gives the summary", async () => {
		const fetchImpl = answer(summary());
		const got = await readStudySummary(fetchImpl, "America/New_York");
		expect(got.streak).toBe(3);
		expect(got.calendar.days).toHaveLength(1);
		expect(fetchImpl).toHaveBeenCalledWith("/api/study/summary?tz=America%2FNew_York");
	});

	it("asks for an update when the computer does not know the route", async () => {
		for (const status of [403, 404]) {
			const error = await readStudySummary(
				answer({ error: "This action is available only on the desktop." }, status),
				"UTC",
			).catch((e: unknown) => e);
			expect(describeError(error)).toBe(STUDY_UPDATE_NEEDED);
		}
	});

	it("gives a clear message for a body that is not a summary", async () => {
		const error = await readStudySummary(answer({ streak: "three" }), "UTC").catch(
			(e: unknown) => e,
		);
		expect(describeError(error)).toBe(STUDY_BODY_NOT_VALID);
	});

	it.each([
		["solo:newer", /Update OrbiTutor on this phone/],
		["solo:full", /This phone has no space/],
		["solo:store", /The phone cannot open its saved lessons/],
	])("says why the store of the phone refused the read (%s)", async (code, text) => {
		const error = await readStudySummary(answer({ error: code }, 503), "UTC").catch(
			(e: unknown) => e,
		);
		expect(describeError(error)).toMatch(text);
	});

	it("shows no raw server text for a server error", async () => {
		const error = await readStudySummary(
			answer({ error: "TypeError: x is undefined" }, 500),
			"UTC",
		).catch((e: unknown) => e);
		expect(describeError(error, () => {})).not.toContain("TypeError");
	});
});

describe("parseStudySummary", () => {
	it("drops a calendar day that is not valid and keeps the others", () => {
		const body = summary({
			calendar: {
				month: "2026-12",
				leadingBlanks: 1,
				days: [{ date: "2026-12-01", count: 2, shade: 1, future: false }, { date: 5 }, null],
			},
		});
		expect(parseStudySummary(body).calendar.days).toEqual([
			{ date: "2026-12-01", count: 2, shade: 1, future: false },
		]);
	});

	it("refuses a body with missing counts", () => {
		expect(() => parseStudySummary(summary({ counts: { week: {} } }))).toThrow();
	});

	it("refuses a shade out of range", () => {
		const body = summary({
			calendar: {
				month: "2026-12",
				leadingBlanks: 0,
				days: [{ date: "2026-12-01", count: 2, shade: 7, future: false }],
			},
		});
		expect(parseStudySummary(body).calendar.days).toEqual([]);
	});
});
