/** A lesson engine with scripted replies: no network, no model. */
import { chatGPTModel, type PiEngine } from "lh-solo-engine";

type Block =
	| { type: "text"; text: string }
	| { type: "toolCall"; id: string; name: string; arguments: unknown };
/** The blocks of a reply, an error text, a reply that waits until the test ends it, or one made from the request. */
export type Scripted =
	| Block[]
	| { error: string }
	| Promise<Block[]>
	| ((context: unknown) => Block[] | Promise<Block[]>);

let calls = 0;
export const say = (text: string): Block => ({ type: "text", text });
export const call = (name: string, args: unknown): Block => ({
	type: "toolCall",
	id: `call_${++calls}`,
	name,
	arguments: args,
});

export const QUESTION = {
	question: "What pulls the sea?",
	options: [
		{ label: "The Moon", value: "a" },
		{ label: "The wind", value: "b" },
	],
	explanation: "The Moon pulls the sea.",
	correctAnswer: "a",
};

export function scriptedEngine(replies: Scripted[]) {
	const model = chatGPTModel("gpt-5.5")!;
	const contexts: unknown[] = [];
	const message = (content: Block[], stopReason: string, errorMessage?: string) => ({
		role: "assistant",
		api: model.api,
		provider: "chatgpt",
		model: model.id,
		content,
		stopReason,
		...(errorMessage ? { errorMessage } : {}),
		timestamp: Date.now(),
		usage: {
			input: 10,
			output: 5,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 15,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
	});
	const streamFn = (_model: unknown, context: unknown, options?: unknown) => {
		contexts.push(context);
		const next = replies.shift();
		if (!next) throw new Error("The test has no more replies.");
		const signal = (options as { signal?: AbortSignal } | undefined)?.signal;
		const aborted = new Promise<null>((done) =>
			signal?.addEventListener("abort", () => done(null)),
		);
		const result = (async () => {
			const reply = await Promise.race([
				typeof next === "function" ? next(context) : next,
				aborted,
			]);
			if (!reply) return message([], "aborted", "aborted");
			if ("error" in reply) return message([], "error", reply.error);
			return message(reply, reply.some((b) => b.type === "toolCall") ? "toolUse" : "stop");
		})();
		return {
			result: () => result,
			[Symbol.asyncIterator]: async function* () {
				const m = await result;
				yield { type: "start", partial: m };
				yield m.stopReason === "error" || m.stopReason === "aborted"
					? { type: "error", reason: m.stopReason, error: m }
					: { type: "done", reason: m.stopReason, message: m };
			},
		};
	};
	const engine: PiEngine = { model, level: "low", streamFn };
	return { engine, contexts, replies };
}
