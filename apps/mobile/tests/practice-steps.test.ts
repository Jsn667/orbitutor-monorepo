/**
 * Slice L1 on the phone: the step strengths of one lesson from the computer
 * (GET /api/practice/steps through the gateway), the last known data when
 * the computer cannot be reached, and the error texts.
 */
import { act, renderHook } from "@testing-library/react-native";

import { SessionApiError } from "@/lib/sessions";
import { describeError } from "@/lib/user-error";
import {
	clearLastKnownSteps,
	lastUpdatedText,
	loadStepStrength,
	readPracticeSteps,
	useStepStrength,
} from "@/lib/practice-steps";

const due = new Date(2026, 11, 2, 9).toISOString();
const step = (stepId: string) => ({
	stepId,
	level: "new",
	completedAt: null,
	dueAt: due,
	sessions: 0,
});
const answer = (body: unknown, status = 200) =>
	(async () =>
		new Response(JSON.stringify(body), {
			status,
			headers: { "content-type": "application/json" },
		})) as unknown as typeof fetch;
const offline = (async () => {
	throw new TypeError("Network request failed");
}) as unknown as typeof fetch;

beforeEach(() => clearLastKnownSteps());

describe("readPracticeSteps", () => {
	it("asks for the lesson's steps and gives them", async () => {
		const calls: string[] = [];
		const fetchImpl = (async (url: string) => {
			calls.push(url);
			return answer({ lessonChatId: "chat_1", steps: [step("a")] })(url);
		}) as unknown as typeof fetch;
		expect(await readPracticeSteps(fetchImpl, "chat_1")).toEqual([step("a")]);
		expect(calls).toEqual(["/api/practice/steps?lesson=chat_1"]);
	});

	it("throws a SessionApiError with the status for a refusal", async () => {
		const error = await readPracticeSteps(
			answer({ error: "The practice data could not be read." }, 500),
			"chat_1",
		).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(SessionApiError);
		expect((error as SessionApiError).status).toBe(500);
	});

	it("refuses a body that is not valid or is for another lesson (error state: a bad body)", async () => {
		for (const body of [{ nope: true }, { lessonChatId: "chat_2", steps: [] }]) {
			const error = await readPracticeSteps(answer(body), "chat_1").catch((e: unknown) => e);
			expect(describeError(error, jest.fn())).toBe(
				"The computer sent step data that the phone cannot read. Update OrbiTutor on the computer.",
			);
		}
	});
});

describe("loadStepStrength", () => {
	const now = new Date(2026, 11, 1, 10, 42).getTime();

	it("gives the views and the time of the read", async () => {
		const strength = await loadStepStrength(
			answer({ lessonChatId: "chat_1", steps: [step("a")] }),
			"chat_1",
			now,
		);
		expect(strength.error).toBeNull();
		expect(strength.updatedAt).toBe(now);
		expect(strength.checkedAt).toBe(now);
		expect([...strength.views.keys()]).toEqual(["a"]);
	});

	it("keeps the last known data when the computer cannot be reached (error state: no connection)", async () => {
		await loadStepStrength(answer({ lessonChatId: "chat_1", steps: [step("a")] }), "chat_1", now);
		const later = await loadStepStrength(offline, "chat_1", now + 60_000);
		expect([...later.views.keys()]).toEqual(["a"]);
		expect(later.updatedAt).toBe(now);
		expect(later.checkedAt).toBe(now + 60_000);
		expect(later.error).toBe(
			"The phone lost the connection to the computer. Check that the computer is on and that OrbiTutor is open, and then try again.",
		);
	});

	it("gives no views and the error when nothing is known yet", async () => {
		const strength = await loadStepStrength(offline, "chat_1", now);
		expect(strength.views.size).toBe(0);
		expect(strength.updatedAt).toBeNull();
		expect(strength.error).toBeTruthy();
	});

	it("shows the computer's read failure as a clear text, with the last known data (error state: ledger cannot be read)", async () => {
		await loadStepStrength(answer({ lessonChatId: "chat_1", steps: [step("a")] }), "chat_1", now);
		const failed = await loadStepStrength(
			answer({ error: "The practice data could not be read." }, 500),
			"chat_1",
			now + 1000,
		);
		expect(failed.error).toBe("The computer could not read the practice data. Try again later.");
		expect([...failed.views.keys()]).toEqual(["a"]);
		expect(failed.updatedAt).toBe(now);
	});

	it("clears the error and keeps the new data after a good read that follows a failure", async () => {
		await loadStepStrength(
			answer({ lessonChatId: "chat_1", steps: [step("a")] }),
			"chat_1",
			now - 5000,
		);
		expect((await loadStepStrength(offline, "chat_1", now)).error).toBeTruthy();
		const next = await loadStepStrength(
			answer({ lessonChatId: "chat_1", steps: [step("b")] }),
			"chat_1",
			now + 5000,
		);
		expect(next.error).toBeNull();
		expect(next.updatedAt).toBe(now + 5000);
		expect([...next.views.keys()]).toEqual(["b"]);
		const again = await loadStepStrength(offline, "chat_1", now + 9000);
		expect([...again.views.keys()]).toEqual(["b"]);
		expect(again.updatedAt).toBe(now + 5000);
	});

	it("keeps the data of each lesson apart", async () => {
		await loadStepStrength(answer({ lessonChatId: "chat_1", steps: [step("a")] }), "chat_1", now);
		const other = await loadStepStrength(offline, "chat_2", now);
		expect(other.views.size).toBe(0);
	});
});

describe("the computer's practice refusals", () => {
	it("has a clear text for each", () => {
		const log = jest.fn();
		expect(
			describeError(
				new SessionApiError("The practice data could not be read.", 500, {
					error: "The practice data could not be read.",
				}),
				log,
			),
		).toBe("The computer could not read the practice data. Try again later.");
		expect(
			describeError(
				new SessionApiError("The lesson does not exist.", 404, {
					error: "The lesson does not exist.",
				}),
				log,
			),
		).toBe("This lesson is not on the computer anymore.");
		expect(
			describeError(
				new SessionApiError("The lesson id is missing or not valid.", 400, {
					error: "The lesson id is missing or not valid.",
				}),
				log,
			),
		).toBe("The phone asked for a lesson that is not valid. Go back and open the lesson again.");
		expect(log).not.toHaveBeenCalled();
	});
});

describe("lastUpdatedText", () => {
	it("says the time of the last read", () => {
		const at = new Date(2026, 11, 1, 9, 5).getTime();
		const text = lastUpdatedText(at);
		expect(text.startsWith("Last updated ")).toBe(true);
		expect(text.endsWith(".")).toBe(true);
		// The minutes of the read show, so the learner can see how old the data is.
		expect(text).toContain("05");
		expect(lastUpdatedText(new Date(2026, 11, 1, 9, 47).getTime())).toContain("47");
	});
});

describe("useStepStrength", () => {
	it("shows no data of the previous lesson while the new lesson's read is open", async () => {
		const fetchImpl = (async (url: string) => {
			if (url.endsWith("chat_2")) return new Promise<Response>(() => {});
			return new Response(JSON.stringify({ lessonChatId: "chat_1", steps: [step("a")] }));
		}) as unknown as typeof fetch;
		const { result, rerender } = await renderHook(
			({ id }: { id: string }) => useStepStrength(fetchImpl, id, true),
			{ initialProps: { id: "chat_1" } },
		);
		await act(async () => {});
		expect([...(result.current?.views.keys() ?? [])]).toEqual(["a"]);
		await rerender({ id: "chat_2" });
		await act(async () => {});
		expect(result.current).toBeNull();
	});
});
