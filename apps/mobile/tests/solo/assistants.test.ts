/**
 * The assistants of a lesson on this phone (issue 12 F1), with the desktop's
 * job runner, a real SQLite store and scripted models. Each error state of
 * docs/ISSUES.md, slice F, that is not on a screen has its test here or in
 * assistant-limits.test.ts.
 */
import { keyEngine, providerModels } from "lh-solo-engine";

import type { SearchProvider } from "@/lib/shared";
import { createLessonTurns, SoloRefusal } from "@/solo/lesson-turns";

import {
	app,
	buildDemo,
	CLEAN,
	DEMO,
	drawFigure,
	FIGURE,
	jobOf,
	lastText,
	later,
	lesson,
	page,
	parts,
	steers,
	store,
	text,
	until,
	wait,
} from "../helpers/assistants-app";
import { call, QUESTION, say, scriptedEngine } from "../helpers/scripted-engine";

it("builds a demo while the teacher teaches, and gives it to the lesson in a new turn", async () => {
	const id = lesson();
	const a = app(
		[[call("demo", DEMO)], [say("I'm having a demo built.")], [say("Try the slider.")]],
		buildDemo("<p>the demo</p>"),
	);
	await a.send(id, text("Show me."));
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
	expect(a.slots).toEqual(["cheap"]);
	const [steer] = steers(a.messages(id));
	expect(steer!.details).toMatchObject({ kind: "demo", result: { html: "<p>the demo</p>" } });
	expect(lastText(a.messages(id))).toContain("Try the slider.");
	expect(jobOf(id)).toMatchObject({
		status: "done",
		delivery: { status: "delivered" },
		usage: { inputTokens: 30 },
	});
	expect(parts.runDemo).toHaveBeenCalledWith("<p>the demo</p>", undefined);
});

it("draws a figure with the Vision model", async () => {
	const id = lesson();
	const a = app([[call("visual", FIGURE)], [say("Wait.")], [say("Look.")]], drawFigure());
	await a.send(id, text("Draw it."));
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
	expect(a.slots).toEqual(["vision"]);
	expect(steers(a.messages(id))[0]!.details.result.svg).toBe("<svg></svg>");
	expect(parts.renderSvg).toHaveBeenCalledWith("<svg></svg>");
});

it("researches with the search engine and the page reader", async () => {
	const id = lesson();
	const search = jest.fn(async () => [
		{ title: "Tides", url: "https://a.example/", snippet: "The Moon" },
	]);
	const a = app(
		[[call("research", { question: "Why tides?" })], [say("I check.")], [say("So.")]],
		[
			[call("web_search", { query: "tides" })],
			[call("web_fetch", { url: "https://a.example/" })],
			[say("The Moon [Tides](https://a.example/)")],
		],
		{ search: async () => ({ id: "tavily", search }) as SearchProvider },
	);
	await a.send(id, text("Check it."));
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
	expect(search).toHaveBeenCalledWith("tides", expect.any(Number));
	expect(parts.readPage).toHaveBeenCalledWith("https://a.example/", expect.anything());
	expect(steers(a.messages(id))[0]!.details.result.sources).toEqual([
		{ title: "Tides", url: "https://a.example/" },
	]);
});

it("reads a page with no text one time, and asks no other service (r.jina.ai) for it, also with a Google key", async () => {
	const sent = jest.fn(async () => new Response("Markdown Content: " + "x".repeat(900)));
	for (const google of [false, true]) {
		// The Google package is the only code of the engine with a global fetch.
		if (google) keyEngine(providerModels("google")[0]!, "test-key", sent as typeof fetch);
		const id = lesson();
		parts.readPage.mockImplementationOnce(async (url) => ({
			...page(url),
			text: async () => "<html><body><script>app()</script></body></html>",
		}));
		const a = app(
			[[call("research", { question: "Why?" })], [say("I check.")], [say("So.")]],
			[[call("web_fetch", { url: "https://a.example/" })], [say("No text there.")]],
			{ search: async () => ({ id: "tavily", search: async () => [] }) as SearchProvider },
		);
		await a.send(id, text("Check it."));
		await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
		expect(parts.readPage).toHaveBeenCalledTimes(1);
		parts.readPage.mockClear();
	}
	expect(sent).not.toHaveBeenCalled();
});

it("practice can use research", async () => {
	const { id } = store.chats.createChat("Practice", "practice");
	const a = app(
		[[call("research", { question: "Why?" })], [say("I check.")], [say("So.")]],
		[[say("Brief")]],
	);
	await a.send(id, text("Give me a problem."));
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
	expect(steers(a.messages(id))).toHaveLength(1);
});

it("gives a result to the turn that runs now", async () => {
	const id = lesson();
	const slow = later();
	const a = app([[call("demo", DEMO)], slow.reply, [say("And here is your demo.")]], buildDemo());
	await a.send(id, text("Show me."));
	await until(() => jobOf(id)?.status === "done");
	expect(steers(a.messages(id))).toHaveLength(0);
	slow.give([say("The idea.")]);
	await until(() => !a.turns.running(id));
	expect(a.teacher.replies).toHaveLength(0);
	expect(steers(a.messages(id))).toHaveLength(1);
	expect(store.chats.getChat(id)!.turns).toHaveLength(1);
	await wait();
	expect(steers(a.messages(id))).toHaveLength(1);
	expect(jobOf(id).delivery?.status).toBe("delivered");
});

it("one turn takes all the results that wait", async () => {
	const id = lesson();
	const ends = [later(), later()];
	const a = app(
		[[call("demo", DEMO), call("visual", FIGURE)], [say("Two come.")], [say("Both.")]],
		[],
		{
			openEngine: async (slot) =>
				scriptedEngine(
					slot === "cheap"
						? [...buildDemo().slice(0, 2), ends[0]!.reply]
						: [...drawFigure().slice(0, 2), ends[1]!.reply],
				).engine,
			graceMs: 80,
		},
	);
	await a.send(id, text("Show me."));
	await until(() => a.teacher.contexts.length === 2 && !a.turns.running(id));
	for (const end of ends) end.give([say("Done.")]);
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
	expect(steers(a.messages(id)).map((s) => s.details.kind)).toHaveLength(2);
});

// Error states

it("an assistant fails: the teacher gets the failure and goes on", async () => {
	const id = lesson();
	const a = app(
		[[call("visual", FIGURE)], [say("Wait.")], [say("In words, then.")]],
		[
			{
				error:
					"You reached the usage limit of your provider. Check your account there, or try again later.",
			},
		],
	);
	await a.send(id, text("Draw it."));
	await until(() => steers(a.messages(id)).length === 1 && !a.turns.running(id));
	expect(jobOf(id)).toMatchObject({ status: "error", activity: "failed" });
	expect(steers(a.messages(id))[0]!.content).toContain("could not be made");
	// The failure can come before the end of the turn, or start a new one.
	const seen = a.teacher.contexts.map((c) => JSON.stringify(c)).at(-1);
	expect(seen).toContain("could not be made");
});

it.each(["noModel", "keyMissing", "modelGone", "signIn"] as const)(
	"no model for the assistant (%s): it does not start, and the teacher gets the failure",
	async (code) => {
		const id = lesson();
		const a = app([[call("visual", FIGURE)], [say("Wait.")], [say("In words.")]], [], {
			openEngine: () => Promise.reject(new SoloRefusal(code)),
		});
		await a.send(id, text("Draw it."));
		await until(() => steers(a.messages(id)).length === 1 && !a.turns.running(id));
		expect(jobOf(id).status).toBe("error");
		expect(jobOf(id).error).toMatch(/^No model configured/);
		expect(steers(a.messages(id))).toHaveLength(1);
	},
);

it("no internet when the assistant opens its model: a failure with our own text", async () => {
	const id = lesson();
	const a = app([[call("visual", FIGURE)], [say("Wait.")], [say("In words.")]], [], {
		openEngine: () => Promise.reject(new SoloRefusal("network", new Error("secret detail"))),
	});
	await a.send(id, text("Draw it."));
	await until(() => steers(a.messages(id)).length === 1 && !a.turns.running(id));
	expect(jobOf(id).error).toContain("could not reach ChatGPT");
	expect(JSON.stringify([jobOf(id), a.messages(id)])).not.toContain("secret detail");
});

it("the app closed during the work: the assistant starts again when the app opens", async () => {
	const id = lesson();
	const first = app([[call("demo", DEMO)], [say("Wait.")]], [new Promise(() => {})]);
	await first.send(id, text("Show me."));
	await until(() => !first.turns.running(id) && jobOf(id)?.status === "running");

	const next = app([[say("Here it is.")]], buildDemo());
	expect((await next.jobs(id)).jobs[0]!.status).toBe("running");
	next.turns.assistants.resume();
	await until(() => next.teacher.replies.length === 0 && !next.turns.running(id));
	expect(steers(next.messages(id))).toHaveLength(1);
});

it("the app stopped in the background: the failure is not shown, and the assistant runs again", async () => {
	const id = lesson();
	const cut = later();
	const a = app(
		[[call("demo", DEMO)], [say("Wait.")], [say("Here it is.")]],
		[cut.reply, ...buildDemo()],
	);
	await a.send(id, text("Show me."));
	await until(() => a.helper.contexts.length === 1 && !a.turns.running(id));
	a.turns.assistants.pause();
	cut.give({ error: "The provider stopped the reply because of an error. Try again." });
	await wait();
	expect(jobOf(id)).toMatchObject({ status: "running" });
	expect(jobOf(id).error).toBeUndefined();
	expect(a.helper.contexts).toHaveLength(1);
	a.turns.assistants.resume();
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
	expect(jobOf(id).status).toBe("done");
	expect(steers(a.messages(id))).toHaveLength(1);
});

it("a failure after the return is not hidden", async () => {
	const id = lesson();
	const a = app(
		[[call("demo", DEMO)], [say("Wait.")], [say("In words.")]],
		[{ error: "The provider stopped the reply because of an error. Try again." }],
	);
	a.turns.assistants.pause();
	a.turns.assistants.resume();
	await a.send(id, text("Show me."));
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
	expect(jobOf(id).status).toBe("error");
});

it("no turn starts while the app is in the background", async () => {
	const id = lesson();
	const last = later();
	const a = app(
		[[call("visual", FIGURE)], [say("Wait.")], [say("Look.")]],
		[...drawFigure().slice(0, 2), last.reply],
	);
	await a.send(id, text("Draw it."));
	await until(() => a.helper.contexts.length === 3 && !a.turns.running(id));
	a.turns.assistants.pause();
	last.give([say("Two circles.")]);
	await until(() => jobOf(id).status === "done");
	await wait();
	expect(a.teacher.replies).toHaveLength(1);
	a.turns.assistants.resume();
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
});

it("a result that comes while a question is open waits for the answer", async () => {
	const id = lesson();
	const quiz = call("quiz", { ...QUESTION, type: "check", nodeId: "pull" });
	const plan = call("plan_init", { mermaid: "graph TD\n  pull[The Moon] --> bulge[Bulges]" });
	const a = app(
		[[plan], [say("Here.")], [call("visual", FIGURE), quiz], [say("Right, and look.")]],
		drawFigure(),
	);
	await a.send(id, text("Plan it."));
	await until(() => !a.turns.running(id));
	await a.send(id, text("Draw it."));
	await until(() => !a.turns.running(id) && jobOf(id)?.status === "done");
	await wait();
	expect(a.teacher.replies).toHaveLength(1);
	expect(steers(a.messages(id))).toHaveLength(0);
	await a.send(id, {
		type: "answer",
		toolCallId: (quiz as { id: string }).id,
		answer: {
			kind: "quiz",
			questionText: QUESTION.question,
			dontKnow: false,
			answers: ["a"],
			answeredAt: "2026-12-27T10:00:00.000Z",
		},
	});
	await until(() => !a.turns.running(id));
	expect(steers(a.messages(id))).toHaveLength(1);
	expect(a.teacher.replies).toHaveLength(0);
	expect(jobOf(id).delivery?.status).toBe("delivered");
});

it("the turn with a result does not start: the result comes with the next turn", async () => {
	const id = lesson();
	let refuse = false;
	const teacher = scriptedEngine([
		[call("visual", FIGURE)],
		[say("Wait.")],
		[say("Yes, and look.")],
	]);
	const figure = later();
	const turns = createLessonTurns({
		store,
		updateFlushMs: 1,
		openEngine: async () => {
			if (refuse) throw new SoloRefusal("network");
			return teacher.engine;
		},
		assistants: {
			openEngine: async () => scriptedEngine([...drawFigure().slice(0, 2), figure.reply]).engine,
			search: async () => null,
			graceMs: 5,
		},
	});
	await turns.run(id, { type: "text", text: "Draw it." });
	await until(() => !turns.running(id));
	refuse = true;
	figure.give([say("Two circles.")]);
	await until(() => jobOf(id).status === "done");
	await wait();
	expect(jobOf(id).delivery?.status).toBe("pending");
	expect(turns.failure(id)).toBeUndefined();
	expect(steers(store.chats.getChat(id)!.messages)).toHaveLength(0);
	refuse = false;
	await turns.run(id, { type: "text", text: "Go on." });
	await until(() => !turns.running(id));
	expect(steers(store.chats.getChat(id)!.messages)).toHaveLength(1);
	expect(teacher.replies).toHaveLength(0);
});

it("a result does not start a turn after a failed reply: Try again takes it", async () => {
	const id = lesson();
	const figure = later();
	const a = app(
		[
			[call("visual", FIGURE)],
			{ error: "The provider is not available now. Try again later." },
			[say("Look.")],
		],
		[...drawFigure().slice(0, 2), figure.reply],
	);
	await a.send(id, text("Draw it."));
	await until(() => !a.turns.running(id) && a.helper.contexts.length === 3);
	figure.give([say("Two circles.")]);
	await until(() => jobOf(id).status === "done");
	await wait();
	expect(a.teacher.replies).toHaveLength(1);
	expect((await a.send(id, { type: "retry" })).status).toBe(200);
	await until(() => !a.turns.running(id));
	expect(steers(a.messages(id))).toHaveLength(1);
});

it("the app closed during the turn with a result: the session offers Try again", async () => {
	const id = lesson();
	const a = app([[call("visual", FIGURE)], [say("Wait.")], new Promise(() => {})], drawFigure());
	await a.send(id, text("Draw it."));
	await until(() => a.teacher.contexts.length === 3);
	const next = app([[say("Look.")]], []);
	const record = next.turns.get(id)!;
	expect(record.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "error" });
	expect((await next.send(id, { type: "retry" })).status).toBe(200);
	await until(() => !next.turns.running(id));
	expect(lastText(next.messages(id))).toContain("Look.");
});

it("the session is deleted during the work: the assistant stops and its result is dropped", async () => {
	const id = lesson();
	const slow = later();
	const a = app([[call("demo", DEMO)], [say("Wait.")]], [slow.reply, ...buildDemo()]);
	await a.send(id, text("Show me."));
	await until(() => a.helper.contexts.length === 1 && !a.turns.running(id));
	store.chats.deleteChat(id);
	slow.give([call("write_demo", { html: "<p>x</p>" })]);
	await wait();
	expect(a.helper.contexts).toHaveLength(1);
	expect(store.jobs.listJobs(id)).toEqual([]);
	expect(store.chats.getChat(id)).toBeNull();
});

it("the hidden page does not answer: the assistant reads it and tries again", async () => {
	const id = lesson();
	parts.runDemo.mockRejectedValueOnce(new Error("the page did not answer"));
	const a = app(
		[[call("demo", DEMO)], [say("Wait.")], [say("Here.")]],
		[...buildDemo("<p>1</p>").slice(0, 2), ...buildDemo("<p>2</p>")],
	);
	await a.send(id, text("Show me."));
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
	expect(JSON.stringify(a.helper.contexts[2])).toContain("the page did not answer");
	expect(steers(a.messages(id))[0]!.details.result.html).toBe("<p>2</p>");
});

it("a demo needs a file that the phone blocks: the assistant reads it and fixes the demo", async () => {
	const id = lesson();
	parts.runDemo.mockResolvedValueOnce({
		...CLEAN,
		failedRequests: ["evil.example (the phone blocks this host)"] as never,
		ok: false,
	});
	const a = app(
		[[call("demo", DEMO)], [say("Wait.")], [say("Here.")]],
		[...buildDemo("<p>1</p>").slice(0, 2), ...buildDemo("<p>2</p>")],
	);
	await a.send(id, text("Show me."));
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
	expect(JSON.stringify(a.helper.contexts[2])).toContain("the phone blocks this host");
	expect(steers(a.messages(id))[0]!.details.result.html).toBe("<p>2</p>");
});

it("no search key: research learns that it cannot search, and reads pages", async () => {
	const id = lesson();
	const a = app(
		[[call("research", { question: "Why?" })], [say("I check.")], [say("So.")]],
		[
			[call("web_search", { query: "tides" })],
			[call("web_fetch", { url: "https://a.example/" })],
			[say("No web search. [Tides](https://a.example/)")],
		],
	);
	await a.send(id, text("Check it."));
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
	expect(JSON.stringify(a.helper.contexts[1])).toContain("web_search is not available");
	expect(jobOf(id).status).toBe("done");
});

it("a page is refused: research reads the reason and tries another page", async () => {
	const id = lesson();
	parts.readPage.mockRejectedValueOnce(new Error("This address is not public."));
	const a = app(
		[[call("research", { question: "Why?" })], [say("I check.")], [say("So.")]],
		[
			[call("web_fetch", { url: "https://router.example/" })],
			[call("web_fetch", { url: "https://a.example/" })],
			[say("OK [Tides](https://a.example/)")],
		],
	);
	await a.send(id, text("Check it."));
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
	expect(JSON.stringify(a.helper.contexts[1])).toContain("This address is not public.");
	expect(jobOf(id).status).toBe("done");
});

it("a session from the computer does not start an assistant here", async () => {
	const id = lesson();
	const record = store.chats.getChat(id)!;
	store.chats.importChat({ ...record, id: "remote" }, "mirror");
	store.jobs.createJob({ kind: "demo", chatId: "remote", toolCallId: "t", input: DEMO });
	const a = app([], buildDemo());
	a.turns.assistants.resume();
	await wait();
	expect(a.helper.contexts).toHaveLength(0);
});

it("saves the invert switch of a figure", async () => {
	const id = lesson();
	const a = app([[call("visual", FIGURE)], [say("Wait.")], [say("Look.")]], drawFigure());
	await a.send(id, text("Draw it."));
	await until(() => a.teacher.replies.length === 0 && !a.turns.running(id));
	const messageId = steers(a.messages(id))[0]!.id;
	const path = `/api/chats/${id}/artifact-ui`;
	const res = await a.post(path, { input: { messageId, inverted: true } });
	expect(res.status).toBe(200);
	expect(steers(a.messages(id))[0]!.details).toMatchObject({ ui: { inverted: true } });
	expect((await a.post(path, { input: { messageId } })).status).toBe(400);
});
