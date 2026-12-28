/**
 * The limits of the assistants on this phone (D-031): Stop, the time, the
 * number of requests, the trips to the background, and when no turn starts.
 */
import { chatGPTStreamError } from "lh-solo-engine";

import type { ChatRecord, LhMessage } from "@/lib/shared";
import { NO_ANSWER, TOO_MANY_REQUESTS, TOO_MANY_STARTS } from "@/solo/assistant-work";

import {
	app,
	buildDemo,
	DEMO,
	drawFigure,
	FIGURE,
	jobOf,
	later,
	lesson,
	steers,
	store,
	text,
	until,
	wait,
} from "../helpers/assistants-app";
import { call, QUESTION, say, scriptedEngine, type Scripted } from "../helpers/scripted-engine";

const LIMIT = {
	error:
		"You reached the usage limit of your provider. Check your account there, or try again later.",
};
const CUT = {
	error: "The app could not reach the provider. Check your connection, and then try again.",
};
const never = () => new Promise<never>(() => {});
const demoLesson = (...more: Scripted[]): Scripted[] => [
	[call("demo", DEMO)],
	[say("Wait.")],
	...more,
];
const custom = (messages: LhMessage[], type: string) =>
	messages.filter((m) => m.role === "custom" && m.customType === type);

describe("the learner ends an assistant", () => {
	it("stops its work, and the teacher hears that no result comes", async () => {
		const id = lesson();
		const slow = later();
		const a = app(demoLesson([say("Then in words.")]), [slow.reply, ...buildDemo()]);
		await a.send(id, text("Show me."));
		await until(() => a.helper.contexts.length === 1 && !a.turns.running(id));
		const end = () => a.post("/api/activity/abort", { kind: "job", id: jobOf(id).id });
		expect((await end()).status).toBe(200);
		slow.give([call("write_demo", { html: "<p>x</p>" })]);
		await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
		expect(jobOf(id)).toMatchObject({
			status: "error",
			error: "Aborted by learner",
			activity: "aborted",
			delivery: { kind: "abort", status: "delivered" },
		});
		expect(custom(a.messages(id), "subagent-abort")).toHaveLength(1);
		expect(steers(a.messages(id))).toHaveLength(0);
		expect(a.helper.contexts).toHaveLength(1);
		expect((await end()).status).toBe(409);
		expect((await a.post("/api/activity/abort", { kind: "job", id: "job_no" })).status).toBe(404);
	});

	it("does not start it again with the app", async () => {
		const id = lesson();
		const a = app(demoLesson([say("OK.")]), [never(), ...buildDemo()]);
		await a.send(id, text("Show me."));
		await until(() => a.helper.contexts.length === 1 && !a.turns.running(id));
		a.turns.assistants.pause();
		a.turns.assistants.abort(jobOf(id).id);
		a.turns.assistants.resume();
		await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
		await wait();
		expect(a.helper.contexts).toHaveLength(1);
	});
});

describe("an assistant that does not end", () => {
	it("fails when the model gives no sign of work", async () => {
		const id = lesson();
		const a = app(demoLesson([say("In words.")]), [never()], {
			limits: { quietMs: 40, nearMs: 5 },
		});
		await a.send(id, text("Show me."));
		await until(() => steers(a.messages(id)).length === 1 && !a.turns.running(id));
		expect(jobOf(id)).toMatchObject({ status: "error", error: NO_ANSWER });
		expect(steers(a.messages(id))[0]!.content).toContain("could not be");
	});

	it("fails when its model does not open", async () => {
		const id = lesson();
		const a = app(demoLesson([say("In words.")]), [], {
			openEngine: never,
			limits: { quietMs: 40, nearMs: 5 },
		});
		await a.send(id, text("Show me."));
		await until(() => steers(a.messages(id)).length === 1 && !a.turns.running(id));
		expect(jobOf(id).error).toBe(NO_ANSWER);
	});

	it("counts no time in the background", async () => {
		const id = lesson();
		const slow = later();
		const a = app(demoLesson([say("Here.")]), [slow.reply, ...buildDemo().slice(1)], {
			limits: { quietMs: 60, nearMs: 5 },
		});
		a.turns.assistants.pause();
		await a.send(id, text("Show me."));
		await until(() => a.helper.contexts.length === 1 && !a.turns.running(id));
		await wait(120);
		a.turns.assistants.resume();
		slow.give([call("write_demo", { html: "<p>x</p>" })]);
		await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
		expect(jobOf(id).status).toBe("done");
	});

	it("fails after too many model requests", async () => {
		const id = lesson();
		const a = app(
			demoLesson([say("In words.")]),
			Array.from({ length: 9 }, () => [call("write_demo", { html: "<p>x</p>" })]),
			{ limits: { requests: 4, nearMs: 5 } },
		);
		await a.send(id, text("Show me."));
		await until(() => steers(a.messages(id)).length === 1 && !a.turns.running(id));
		expect(jobOf(id)).toMatchObject({ status: "error", error: TOO_MANY_REQUESTS });
		expect(a.helper.contexts).toHaveLength(4);
		expect(jobOf(id).usage?.steps).toBe(4);
	});
});

describe("the app goes to the background", () => {
	it("keeps a real failure, and does not do the work again", async () => {
		const id = lesson();
		const cut = later();
		const a = app(demoLesson([say("In words.")]), [cut.reply, ...buildDemo()]);
		await a.send(id, text("Show me."));
		await until(() => a.helper.contexts.length === 1 && !a.turns.running(id));
		a.turns.assistants.pause();
		cut.give(LIMIT);
		await until(() => jobOf(id).status === "error");
		a.turns.assistants.resume();
		await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
		expect(jobOf(id).error).toContain(LIMIT.error);
		expect(a.helper.contexts).toHaveLength(1);
	});

	it("starts again when the connection ends shortly before", async () => {
		const id = lesson();
		const a = app(demoLesson([say("Here.")]), [CUT, ...buildDemo()], { limits: { nearMs: 2000 } });
		await a.send(id, text("Show me."));
		await until(() => a.helper.contexts.length === 1 && !a.turns.running(id));
		await wait();
		expect(jobOf(id).status).toBe("running");
		a.turns.assistants.pause();
		await wait();
		expect(a.helper.contexts).toHaveLength(1);
		a.turns.assistants.resume();
		await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
		expect(jobOf(id)).toMatchObject({ status: "done", restarts: 1 });
		expect(jobOf(id).error).toBeUndefined();
	});

	it("fails when the connection ends and the app stays open", async () => {
		const id = lesson();
		const a = app(demoLesson([say("In words.")]), [CUT, ...buildDemo()]);
		await a.send(id, text("Show me."));
		await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
		expect(jobOf(id)).toMatchObject({ status: "error", error: CUT.error });
		expect(a.helper.contexts).toHaveLength(1);
	});

	/** The connection ends `after` ms after the app came back. */
	async function cutAfterReturn(after: number, cut: { error: string }) {
		const id = lesson();
		const slow = later();
		const a = app(demoLesson([say("So.")]), [slow.reply, ...buildDemo()], {
			limits: { nearMs: 60 },
		});
		await a.send(id, text("Show me."));
		await until(() => a.helper.contexts.length === 1 && !a.turns.running(id));
		a.turns.assistants.pause();
		a.turns.assistants.resume();
		await wait(after);
		slow.give(cut);
		await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
		return { job: jobOf(id), requests: a.helper.contexts.length };
	}

	it("starts again when the app gets the end just after the return", async () => {
		const { job } = await cutAfterReturn(0, CUT);
		expect(job).toMatchObject({ status: "done", restarts: 1 });
	});

	it("fails when the connection ends later than that", async () => {
		const { job, requests } = await cutAfterReturn(150, CUT);
		expect(job).toMatchObject({ status: "error", error: CUT.error });
		expect(requests).toBe(1);
	});

	it.each([
		"Software caused connection abort",
		"The connection was closed",
		"The network connection was lost.",
		"stream ended with an incomplete reply",
	])("knows a lost connection of ChatGPT: %s", async (raw) => {
		const { job } = await cutAfterReturn(0, { error: chatGPTStreamError(raw) });
		expect(job).toMatchObject({ status: "done", restarts: 1 });
	});

	it("does not start again after a limit of ChatGPT", async () => {
		const { job } = await cutAfterReturn(0, { error: chatGPTStreamError("429") });
		expect(job.status).toBe("error");
	});

	it("does not start the work again without an end", async () => {
		const id = lesson();
		const a = app(
			demoLesson([say("In words.")]),
			Array.from({ length: 9 }, () => () => never() as never),
		);
		const cuts = Array.from({ length: 9 }, later);
		a.helper.replies.splice(0, 9, ...cuts.map((cut) => cut.reply));
		await a.send(id, text("Show me."));
		await until(() => !a.turns.running(id));
		for (const [trip, cut] of cuts.entries()) {
			if (jobOf(id).status !== "running") break;
			await until(() => a.helper.contexts.length === trip + 1);
			a.turns.assistants.pause();
			cut.give(CUT);
			await wait(20);
			a.turns.assistants.resume();
			await wait(20);
		}
		await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
		expect(jobOf(id)).toMatchObject({ status: "error", error: TOO_MANY_STARTS, restarts: 3 });
		expect(a.helper.contexts).toHaveLength(4);
	});

	it("keeps the tokens of the earlier runs", async () => {
		const id = lesson();
		const cut = later();
		const [write] = buildDemo();
		const a = app(demoLesson([say("Here.")]), [write!, cut.reply, ...buildDemo()]);
		await a.send(id, text("Show me."));
		await until(() => a.helper.contexts.length === 2 && !a.turns.running(id));
		a.turns.assistants.pause();
		cut.give(CUT);
		await wait();
		const before = jobOf(id).usage!;
		expect(before.steps).toBeGreaterThan(0);
		a.turns.assistants.resume();
		await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
		expect(jobOf(id).usage).toMatchObject({
			steps: before.steps + 3,
			inputTokens: before.inputTokens! + 30,
			outputTokens: before.outputTokens! + 15,
		});
		expect(jobOf(id).usage!.calls).toHaveLength(before.steps + 3);
	});
});

it("the search keys cannot be read: research works with no search", async () => {
	const id = lesson();
	const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
	const a = app(
		[[call("research", { question: "Why?" })], [say("I check.")], [say("So.")]],
		[[say("The Moon [Tides](https://a.example/)")]],
		{ search: () => Promise.reject(new Error("keychain")) },
	);
	await a.send(id, text("Check it."));
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
	expect(jobOf(id).status).toBe("done");
	warn.mockRestore();
});

it("this phone cannot do a kind of work: the teacher hears why", async () => {
	const id = lesson();
	const a = app(demoLesson([say("In words.")]), buildDemo(), {
		refuse: (kind) => (kind === "demo" ? "Not on this phone." : null),
	});
	await a.send(id, text("Show me."));
	await until(() => steers(a.messages(id)).length === 1 && !a.turns.running(id));
	expect(jobOf(id).error).toBe("Not on this phone.");
	expect(a.helper.contexts).toHaveLength(0);
});

it("a provider repeats its call ids: each call gets its own assistant", async () => {
	const id = lesson();
	const same = (name: string, args: unknown): Scripted => [
		{ ...call(name, args), id: "call_0" } as never,
	];
	const a = app(
		[
			same("demo", DEMO),
			[say("Wait.")],
			[say("Here.")],
			same("visual", FIGURE),
			[say("Two.")],
			[say("Look.")],
		],
		[...buildDemo(), ...drawFigure()],
	);
	await a.send(id, text("Show me."));
	await until(() => a.teacher.replies.length === 3 && !a.turns.running(id));
	await a.send(id, text("Draw it."));
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
	const jobs = store.jobs.listJobs(id);
	expect(jobs.map((job) => job.kind).sort()).toEqual(["demo", "visual"]);
	// The card of each call finds its job with the id in the record.
	const calls = a
		.messages(id)
		.flatMap((m) =>
			m.role === "assistant" ? (m.content as { type: string; id: string; name: string }[]) : [],
		)
		.filter((block) => ["demo", "visual"].includes(block.name));
	expect(calls.map((c) => jobs.find((job) => job.toolCallId === c.id)?.kind)).toEqual([
		"demo",
		"visual",
	]);
});

describe("when a result starts no turn", () => {
	/** A figure whose result waits, in a session that ends with these messages. */
	async function waitsAfter(messages: (record: ChatRecord) => unknown[]) {
		const id = lesson();
		const job = store.jobs.createJob({
			kind: "visual",
			chatId: id,
			toolCallId: "t",
			input: FIGURE,
		});
		store.jobs.updateJob(job.id, {
			status: "done",
			result: { svg: "<svg></svg>" },
			delivery: { kind: "result", status: "pending" },
		});
		store.chats.saveMessages(id, messages(store.chats.getChat(id)!) as LhMessage[]);
		const a = app([[say("Look.")], [say("Yes.")]], []);
		a.turns.assistants.resume();
		await wait();
		return { a, id };
	}
	const reply = (more: object) => ({
		id: "m9",
		role: "assistant",
		content: [{ type: "text", text: "The" }],
		api: "openai-responses",
		provider: "chatgpt",
		model: "gpt-5.5",
		usage: {},
		timestamp: 9,
		...more,
	});
	const quiz = { ...call("quiz", { ...QUESTION, type: "check", nodeId: "pull" }), id: "quiz_9" };
	const result = (more: object) => ({
		id: "m10",
		role: "toolResult",
		toolCallId: "quiz_9",
		toolName: "quiz",
		content: [{ type: "text", text: "x" }],
		timestamp: 10,
		isError: false,
		...more,
	});

	it("control: it starts one after a complete reply", async () => {
		const { a, id } = await waitsAfter((r) => r.messages);
		await until(() => a.teacher.contexts.length === 1 && !a.turns.running(id));
		expect(steers(a.messages(id))).toHaveLength(1);
	});

	it.each([
		["the learner stopped the reply", [reply({ stopReason: "aborted" })]],
		[
			"the learner dismissed the question",
			[
				reply({ content: [quiz], stopReason: "toolUse" }),
				result({
					details: {
						kind: "quiz",
						questionText: "x",
						dismissed: true,
						answers: [],
						answeredAt: "2026-12-27T10:00:00.000Z",
					},
				}),
			],
		],
		[
			"a question was lost",
			[
				reply({ content: [quiz], stopReason: "toolUse" }),
				result({ isError: true, details: { questionRecovery: true } }),
			],
		],
		[
			"the app closed during the reply",
			[{ id: "m9", role: "user", content: "Why?", timestamp: 9 }],
		],
	])("%s", async (_, tail) => {
		const { a, id } = await waitsAfter((r) => [...r.messages, ...tail]);
		expect(a.teacher.contexts).toHaveLength(0);
		expect(jobOf(id).delivery?.status).toBe("pending");
	});

	it("the reply cannot be saved: the result waits, and no turn starts again and again", async () => {
		const id = lesson();
		const slow = later();
		const a = app(
			[[call("visual", FIGURE)], slow.reply, [say("Look.")], [say("Look.")]],
			drawFigure(),
		);
		await a.send(id, text("Draw it."));
		await until(() => a.teacher.contexts.length === 2 && jobOf(id)?.status === "done");
		const save = jest.spyOn(store.chats, "saveMessages").mockImplementation(() => {
			throw new Error("disk full");
		});
		slow.give([say("It comes.")]);
		await until(() => !a.turns.running(id));
		save.mockRestore();
		const asked = a.teacher.contexts.length;
		await wait();
		expect(a.teacher.contexts).toHaveLength(asked);
		expect(jobOf(id).delivery?.status).toBe("pending");
	});

	it("Stop during a reply: the result waits for the learner", async () => {
		const id = lesson();
		const figure = later();
		const a = app(
			[[call("visual", FIGURE)], never(), [say("Look.")]],
			[...drawFigure().slice(0, 2), figure.reply],
		);
		await a.send(id, text("Draw it."));
		await until(() => a.teacher.contexts.length === 2 && a.helper.contexts.length === 3);
		figure.give([say("Two circles.")]);
		await until(() => jobOf(id).status === "done");
		expect(a.turns.abort(id)).toBe(true);
		await until(() => !a.turns.running(id));
		await wait();
		a.turns.assistants.pause();
		a.turns.assistants.resume();
		await wait();
		expect(a.teacher.contexts).toHaveLength(2);
		await a.send(id, text("Go on."));
		await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
		expect(steers(a.messages(id))).toHaveLength(1);
	});
});

it("a running reply gets each result one time", async () => {
	const id = lesson();
	const ends = [later(), later()];
	const slow = later();
	let kinds = 0;
	const a = app(
		[[call("visual", FIGURE), call("visual", FIGURE)], slow.reply, [say("Both.")]],
		[],
		{
			openEngine: async () => {
				const end = ends[kinds++]!;
				return scriptedEngine([...drawFigure().slice(0, 2), end.reply]).engine;
			},
		},
	);
	await a.send(id, text("Draw them."));
	await until(() => a.teacher.contexts.length === 2 && kinds === 2);
	for (const [n, end] of ends.entries()) {
		end.give([say("Done.")]);
		await until(() => store.jobs.listJobs(id).filter((j) => j.status === "done").length === n + 1);
		await wait(20);
	}
	slow.give([say("They come.")]);
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
	await wait();
	expect(steers(a.messages(id))).toHaveLength(2);
	expect(new Set(steers(a.messages(id)).map((s) => s.id)).size).toBe(2);
	expect(a.teacher.contexts).toHaveLength(3);
});
