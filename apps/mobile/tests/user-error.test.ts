/**
 * describeError: the one place that turns an error into text for the
 * screen. No raw server or exception text may reach the user.
 */
import { NotPairedError } from "@/lib/mac-fetch";
import { PairingError } from "@/lib/pairing";
import { SessionApiError } from "@/lib/sessions";
import { UserFacingError, describeError, userMessage } from "@/lib/user-error";

const envelope = (body: unknown) => ({ message: JSON.stringify(body) });

describe("describeError", () => {
	let log: jest.Mock;
	beforeEach(() => {
		log = jest.fn();
	});

	it.each([
		["solo:full", "This phone has no space for the lessons. Free some space, and then try again."],
		[
			"solo:newer",
			"A newer version of OrbiTutor saved these lessons. Update OrbiTutor on this phone.",
		],
		["solo:study", "The phone could not read your study days. Try again."],
	])("says what the learner can do when the lessons do not open: %s", (code, text) => {
		expect(describeError(new Error(code), log)).toBe(text);
		expect(log).not.toHaveBeenCalled();
	});

	it.each([
		["practiceRead", "The phone could not read the practice data. Try again later."],
		["practiceStart", "The phone could not start the practice. Try again."],
		["stepGone", "A step is no longer in the lesson plan. Close the plan, and then open it again."],
		["lessonGone", "This session is not on this phone anymore. Refresh the list."],
		[
			"lessonBroken",
			"This phone cannot read this session, so it did not change it. The session stays in your list.",
		],
		[
			"lessonNewer",
			"A newer version of OrbiTutor saved this session. Update OrbiTutor on this phone.",
		],
		[
			"replyRuns",
			"The teacher is still busy in this session. Wait for the reply to end, or stop it, and then delete the session.",
		],
		[
			"assistantRuns",
			"An assistant still works for this session. Wait for it to end, or stop it, and then delete the session.",
		],
		[
			"copyBusy",
			"Another copy of this session is still busy. Wait for its work to end, and then delete this session.",
		],
		[
			"graphRuns",
			"The phone still finishes its work on this session. Wait a moment, and then try again.",
		],
		["notDeleted", "The phone could not delete this session. It stays in your list. Try again."],
		["folderGone", "This folder is not on this phone anymore. Refresh the list."],
		["folderFull", "Move the sessions out first."],
		["folderInside", "A folder cannot go inside itself or its subfolders."],
		["folderLimit", "This phone has the most folders it can keep (500). Delete a folder first."],
	])("has a text for each refusal of slice S8: %s", (code, text) => {
		expect(describeError(new Error(`solo:${code}`), log)).toBe(text);
		expect(log).not.toHaveBeenCalled();
	});

	it("names the missing model slot for models_not_configured", () => {
		const text = describeError(
			envelope({
				error: "No model configured — set up your models first",
				code: "models_not_configured",
				missing: ["strong"],
			}),
			log,
		);
		expect(text).toBe(
			"Your computer has no Strong model set. In OrbiTutor on the computer, open Settings, select a model, and then send your message again.",
		);
	});

	it("names more than one missing slot", () => {
		const text = describeError(
			envelope({ error: "x", code: "models_not_configured", missing: ["strong", "cheap"] }),
			log,
		);
		expect(text).toContain("no Strong and Cheap model set");
	});

	it("reads models_not_configured from a SessionApiError body too", () => {
		const err = new SessionApiError("raw", 503, {
			error: "x",
			code: "models_not_configured",
			missing: ["vision"],
		});
		expect(describeError(err, log)).toContain("no Vision model set");
	});

	it("tells the user which provider key is missing", () => {
		const text = describeError(
			envelope({
				error: "No Anthropic key is set — add one in Settings → Keys",
				code: "provider_key_missing",
				provider: "anthropic",
				slots: ["strong"],
			}),
			log,
		);
		expect(text).toBe(
			"The Anthropic API key is missing on your computer. In OrbiTutor on the computer, open Settings → Keys and add it.",
		);
	});

	it("tells the user to set up Claude Code when it is the missing provider", () => {
		const text = describeError(
			envelope({
				error: "Claude Code is unavailable. Enable and set it up in Settings → Providers.",
				code: "provider_key_missing",
				provider: "claude-code",
				slots: ["strong"],
			}),
			log,
		);
		expect(text).toBe(
			"Claude Code is not set up on your computer. In OrbiTutor on the computer, open Settings → Providers and set it up.",
		);
	});

	it.each([
		[401, "This phone is not paired with the computer anymore. Pair again."],
		[403, "The phone cannot do this yet. Use OrbiTutor on the computer for it."],
		[404, "This is not here anymore. Go back and refresh the list."],
		[409, "The teacher is still busy with a turn. Wait a moment, and then try again."],
		[413, "This is too long to send. Make it shorter, and then try again."],
		[502, "OrbiTutor on the computer is not ready. Wait a moment, and then try again."],
	])("maps HTTP status %i", (status, expected) => {
		const err = new SessionApiError("raw text from the server", status, { error: "raw" });
		expect(describeError(err, log)).toBe(expected);
	});

	it.each([
		[
			"This phone is not paired, or its pairing was removed.",
			"This phone is not paired with the computer anymore. Pair again.",
		],
		[
			"This action is available only on the desktop.",
			"The phone cannot do this yet. Use OrbiTutor on the computer for it.",
		],
		[
			"The LearnHarness server is not reachable.",
			"OrbiTutor on the computer is not ready. Wait a moment, and then try again.",
		],
		[
			"The OrbiTutor server is not reachable.",
			"OrbiTutor on the computer is not ready. Wait a moment, and then try again.",
		],
	])("maps the gateway body %s (SessionModel keeps no status)", (error, expected) => {
		expect(describeError(envelope({ error }), log)).toBe(expected);
	});

	it("maps a dropped stream", () => {
		expect(
			describeError({ message: "The connection dropped before the turn completed." }, log),
		).toBe("The connection to the computer dropped before the turn ended. Try again.");
	});

	it("maps a network failure", () => {
		expect(describeError(new TypeError("Network request failed"), log)).toBe(
			"The phone lost the connection to the computer. Check that the computer is on and that OrbiTutor is open, and then try again.",
		);
	});

	it("uses the text of errors that the phone wrote for the user", () => {
		expect(describeError(new UserFacingError(userMessage("Written for you.")), log)).toBe(
			"Written for you.",
		);
		expect(
			describeError(new PairingError(userMessage("The pairing code is incomplete.")), log),
		).toBe("The pairing code is incomplete.");
		expect(describeError(new NotPairedError(), log)).toBe(
			"This phone is not paired with a computer. Pair it first.",
		);
		expect(log).not.toHaveBeenCalled();
	});

	it.each([
		[envelope({ error: "retry input requires a failed turn to retry" })],
		[{ message: "retry input requires a failed turn to retry" }],
		[new Error("remoteFetch: expected a relative path, got https://x")],
		[new SessionApiError("Internal error.", 500, { error: "Internal error." })],
		["a thrown string"],
		[undefined],
		[{ message: "" }],
	])("never shows unknown text, and logs it (%p)", (err) => {
		const text = describeError(err, log);
		expect(text).toBe("Something went wrong. Try again.");
		expect(log).toHaveBeenCalledTimes(1);
	});

	describe("SessionModel texts for slices C and D (issue 04)", () => {
		it.each([
			["Could not sync the saved session.", "The phone could not read this session. Try again."],
			["The steer failed (500).", "The teacher did not get your message. Try again."],
			[
				"The steer failed (401).",
				"This phone is not paired with the computer anymore. Pair again.",
			],
			[
				"The steer failed (403).",
				"The phone cannot do this yet. Use OrbiTutor on the computer for it.",
			],
		])("maps %j", (raw, text) => {
			expect(describeError({ message: raw }, log)).toBe(text);
			expect(log).not.toHaveBeenCalled();
		});

		it("maps a failed problem dismissal (issue 06; the phone has no question Skip)", () => {
			expect(describeError({ message: "The dismissal failed (500)." }, log)).toBe(
				"The phone could not dismiss the problem. Try again.",
			);
			expect(log).not.toHaveBeenCalled();
		});

		it.each([
			[
				"thinking input targets no active problem",
				"This problem is not active anymore. Read the session again to see where it stands.",
			],
			[
				"dismiss-problem input targets no active problem",
				"This problem is not active anymore. Read the session again to see where it stands.",
			],
			[
				"next input requires no active problem",
				"A problem is still active. Read the session again to see it.",
			],
			[
				"This problem requires its registered submission editor",
				"This problem uses a plugin. Work on it in OrbiTutor on the computer.",
			],
		])("maps the computer's practice refusal %j (issue 06)", (raw, text) => {
			expect(describeError({ message: JSON.stringify({ error: raw }) }, log)).toBe(text);
			expect(log).not.toHaveBeenCalled();
		});

		it("does not take a text that only looks like the pattern", () => {
			expect(describeError({ message: "The steer failed (500). Stack: x" }, log)).toBe(
				"Something went wrong. Try again.",
			);
			expect(log).toHaveBeenCalled();
		});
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
		const steps = "The practice steps are not valid.";
		expect(describeError(new SessionApiError(steps, 400, { error: steps }), log)).toBe(
			"The computer cannot use these practice steps. Update OrbiTutor on the phone.",
		);
		expect(log).not.toHaveBeenCalled();
	});
});
