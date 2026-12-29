/**
 * ESM (.mts) for top-level await. Run with tsx from the fork folder (see
 * tests/request-marks.test.ts). It gives a lesson with messages of the phone to
 * the desktop's own teacher and prints the request body for each provider. No
 * request leaves this computer: `fetch` refuses each one. The keys are not real.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const fork = process.argv[2]!;
const messages = JSON.parse(process.argv[3]!) as unknown[];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-request-marks-"));
const KEYS = {
	anthropic: ["claude-haiku-4-5", "ANTHROPIC_API_KEY"],
	google: ["gemini-2.5-flash", "GEMINI_API_KEY"],
	openai: ["gpt-4o-mini", "OPENAI_API_KEY"],
	openrouter: ["openai/gpt-4o-mini", "OPENROUTER_API_KEY"],
	mistral: ["mistral-large-latest", "MISTRAL_API_KEY"],
} as const;
const names = Object.values(KEYS).map(([, name]) => [name, "test-key"]);
process.env = {
	...{ NODE_ENV: "test", HOME: tmp, LH_DATA_DIR: tmp, LH_AUTH_FILE: path.join(tmp, "auth.json") },
	...Object.fromEntries(names),
};
fs.writeFileSync(path.join(tmp, "auth.json"), "{}");

try {
	await (await import("./fork-app-info.mts")).configureForkAppInfo(fork);
	const { piEngineForSpec } = await import(path.join(fork, "src/agent/models.ts"));
	const { createTeacherAgent } = await import(path.join(fork, "src/agent/teacher-agent.ts"));
	const bodies: Record<string, string> = {};
	for (const [provider, [id]] of Object.entries(KEYS)) {
		globalThis.fetch = async (input, init) => {
			bodies[provider] ??= await new Request(input, init).text();
			return new Response('{"error":{"message":"stop"}}', { status: 400 });
		};
		const engine = piEngineForSpec({ provider, id });
		const agent = createTeacherAgent(undefined, { engine, messages: messages.slice(0, -1) });
		await agent.prompt(messages.at(-1));
		bodies[provider] = `${engine.model.api}\n${bodies[provider] ?? ""}`;
	}
	await new Promise((done) => process.stdout.write(JSON.stringify(bodies), done));
} finally {
	fs.rmSync(tmp, { recursive: true, force: true });
}
