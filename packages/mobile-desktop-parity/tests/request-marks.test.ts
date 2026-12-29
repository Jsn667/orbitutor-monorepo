/**
 * ADR 0005, slice S8: no provider gets the mark of the phone (`madeOn`). This
 * reads the real request bodies of the desktop. The phone's own bodies are in
 * apps/mobile/tests/solo/opening-lesson.test.ts.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";

const FORK = path.resolve(__dirname, "../../server");

it("the desktop sends a lesson of the phone to each provider with no mark", () => {
	const marks = { madeOn: "phone", received: true, timestamp: 1 };
	const model = { api: "openai-responses", provider: "openai", model: "gpt-4o-mini" };
	const none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
	const usage = { ...none, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	const lesson = [
		{ id: "u1", role: "user", content: "The first question", ...marks },
		{
			...{ id: "a1", role: "assistant", content: [{ type: "text", text: "The first reply" }] },
			...{ ...model, usage, stopReason: "stop", ...marks },
		},
		{ id: "u2", role: "user", content: "The second question", ...marks },
	];
	const stdout = execFileSync(
		path.join(FORK, "../../node_modules/.bin/tsx"),
		[path.join(__dirname, "helpers/fork-request-bodies.mts"), FORK, JSON.stringify(lesson)],
		{ cwd: FORK, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
	);
	const bodies = JSON.parse(stdout) as Record<string, string>;
	expect(Object.values(bodies).map((body) => body.split("\n")[0])).toEqual([
		"anthropic-messages",
		"google-generative-ai",
		"openai-responses",
		"openai-completions",
		"mistral-conversations",
	]);
	for (const body of Object.values(bodies)) {
		for (const part of ["The first question", "The first reply", "The second question"])
			expect(body).toContain(part);
		expect(body).not.toMatch(/"(madeOn|received)":/);
	}
}, 120_000);
