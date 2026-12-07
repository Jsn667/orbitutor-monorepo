import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Agent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { ChatStore } from "@orbitutor/core/ports";
import { runPiTurn } from "../src/server/pi/ui-stream.ts";
import { persistTurn } from "../src/server/turn-service.ts";

/** No engine or network: exercise the runner's awaited listener seam. */
function agentEndingWith(loopFailure?: Error): Agent {
	const listeners: Array<(event: never) => unknown> = [];
	return {
		state: { messages: [] },
		subscribe(listener: (event: never) => unknown) { listeners.push(listener); return () => {}; },
		async continue() {
			await Promise.resolve(); // let the view subscribe before the terminal
			if (loopFailure) throw loopFailure;
			for (const listener of listeners) await listener({ type: "agent_end", messages: [] } as never);
		},
		abort() {},
	} as unknown as Agent;
}

function wireFrames(wire: string): string[] {
	return wire.split("\n\n").filter(Boolean).map(frame => frame.slice("data: ".length));
}

describe("turn settlement recovery", () => {
	it("reports a failed canonical save before DONE and cleans up before reporting", async () => {
		const order: string[] = [];
		const handle = runPiTurn({
			agent: agentEndingWith(),
			onFinish() { order.push("save"); throw new Error("synthetic disk failure"); },
			onSettleFailure() { order.push("cleanup"); },
			onSettleError() { order.push("report"); return "The reply could not be saved."; },
		});
		const frames = wireFrames(await new Response(handle.subscribe()).text());
		assert.deepEqual(order, ["save", "cleanup", "report"]);
		assert.equal(frames.at(-1), "[DONE]");
		assert.equal(frames.filter(f => f.includes('"type":"error"')).length, 1);
		assert.ok(frames.at(-2)?.includes("The reply could not be saved."));
	});

	it("still reports settlement failure when cleanup itself throws", async () => {
		const handle = runPiTurn({
			agent: agentEndingWith(),
			onFinish() { throw new Error("synthetic save failure"); },
			onSettleFailure() { throw new Error("synthetic cleanup failure"); },
			onSettleError: () => "The reply could not be saved.",
		});
		const frames = wireFrames(await new Response(handle.subscribe()).text());
		assert.equal(frames.at(-1), "[DONE]");
		assert.equal(frames.filter(f => f.includes('"type":"error"')).length, 1);
	});

	it("does not replace an already reported loop failure with a second settlement error", async () => {
		let cleanups = 0;
		const handle = runPiTurn({
			agent: agentEndingWith(new Error("synthetic loop failure")),
			onError: () => "An error occurred.",
			onFinish() { throw new Error("synthetic save failure"); },
			onSettleFailure(error, reportedErrorText) {
				cleanups++;
				assert.match(String(error), /synthetic save failure/);
				assert.equal(reportedErrorText, "An error occurred.");
			},
		});
		const frames = wireFrames(await new Response(handle.subscribe()).text());
		assert.equal(cleanups, 1);
		assert.equal(frames.filter(f => f.includes('"type":"error"')).length, 1);
		assert.equal(frames.at(-1), "[DONE]");
	});

	it("a healthy terminal follows persistence and emits no error", async () => {
		let saves = 0;
		const handle = runPiTurn({ agent: agentEndingWith(), onFinish() { saves++; } });
		const frames = wireFrames(await new Response(handle.subscribe()).text());
		assert.equal(saves, 1);
		assert.equal(frames.at(-1), "[DONE]");
		assert.equal(frames.some(f => f.includes('"type":"error"')), false);
	});

	it("confirmDurable (hosted): agent_end and [DONE] wait for the flush, after the save", async () => {
		const order: string[] = [];
		let resolveFlush!: () => void;
		const handle = runPiTurn({
			agent: agentEndingWith(),
			onFinish() { order.push("save"); },
			confirmDurable: () => { order.push("flush"); return new Promise<void>((resolve) => { resolveFlush = resolve; }); },
		});
		const reader = handle.subscribe().getReader();
		const decoder = new TextDecoder();
		let wire = "";
		let ended = false;
		const reading = (async () => {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				wire += decoder.decode(value, { stream: true });
			}
			ended = true;
		})();
		while (!order.includes("flush")) await new Promise((r) => setTimeout(r, 1));
		await new Promise((r) => setTimeout(r, 20));
		assert.deepEqual(order, ["save", "flush"]);
		assert.equal(ended, false, "the stream stays open until the flush confirms");
		assert.equal(wire.includes("agent_end"), false);
		assert.equal(wire.includes("[DONE]"), false);
		handle.abort(); // settled in memory: an abort is a no-op now
		resolveFlush();
		await reading;
		const frames = wireFrames(wire);
		assert.ok(frames.at(-2)?.includes('"type":"agent_end"'));
		assert.equal(frames.at(-1), "[DONE]");
		assert.equal(frames.some((f) => f.includes('"type":"error"')), false);
	});

	it("confirmDurable (hosted): a failed flush sends the error frame between agent_end and [DONE]", async () => {
		const handle = runPiTurn({
			agent: agentEndingWith(),
			onFinish() {},
			onSettleError: () => "The reply could not be saved.",
			confirmDurable: () => Promise.reject(new Error("synthetic flush failure")),
		});
		const frames = wireFrames(await new Response(handle.subscribe()).text());
		assert.ok(frames.at(-3)?.includes('"type":"agent_end"'));
		assert.ok(frames.at(-2)?.includes('"errorText":"The reply could not be saved."'));
		assert.equal(frames.at(-1), "[DONE]");
	});

	it("confirmDurable (hosted): a loop failure reports once and still waits for the flush", async () => {
		let flushes = 0;
		const handle = runPiTurn({
			agent: agentEndingWith(new Error("synthetic loop failure")),
			onError: () => "An error occurred.",
			onFinish() {},
			confirmDurable: async () => { flushes++; throw new Error("synthetic flush failure"); },
		});
		const frames = wireFrames(await new Response(handle.subscribe()).text());
		assert.equal(flushes, 1);
		assert.equal(frames.filter((f) => f.includes('"type":"error"')).length, 1);
		assert.equal(frames.at(-1), "[DONE]");
	});

	it("does not contain a canonical write failure as an empty successful persist", () => {
		const store = {
			getChat: () => ({ messages: [] }),
			saveMessages() { throw new Error("synthetic disk failure"); },
		} as unknown as ChatStore;
		const message = { role: "assistant", content: [{ type: "text", text: "Synthetic reply" }], stopReason: "stop", timestamp: 1 } as AgentMessage;
		assert.throws(() => persistTurn(store, "fixture", 0, [message], false), /The reply could not be saved\./);
	});
});
