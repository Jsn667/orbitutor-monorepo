/**
 * Drain → reconnect (user decision, Wave 3): before a draining machine
 * closes an open SSE stream (GET /api/events, GET /api/chats/[id]/stream),
 * it writes `event: reconnect\ndata: {}\n\n`; a stream that ends on its own
 * never carries it.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hosted-sse-"));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });

await import("./helpers/hosted-hooks.ts"); // first: the server package hooks (src/server/hosted/hooks.ts)
const { hostedSseResponse, turnStreamResponse, RECONNECT_FRAME } = await import("../src/server/hosted/sse.ts");
const { closeSseClients, hasSseClients, resetShutdownStateForTests } = await import("../src/server/hosted/shutdown.ts");
const { runAsUser } = await import("../src/server/hosted/user-context.ts");
const { eventsResponse } = await import("@orbitutor/server/server/events-stream.ts");

const saved = process.env.ORBITUTOR_HOSTED;
afterEach(() => {
	resetShutdownStateForTests();
	if (saved === undefined) delete process.env.ORBITUTOR_HOSTED;
	else process.env.ORBITUTOR_HOSTED = saved;
});
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const asUser = <T>(userId: string, fn: () => T) => runAsUser({ userId, sessionId: "s", epoch: 1 }, fn);

/** A source SSE body the test feeds by hand. */
function source() {
	let push!: (text: string) => void;
	let finish!: () => void;
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			push = (text) => controller.enqueue(new TextEncoder().encode(text));
			finish = () => controller.close();
		},
	});
	return { response: new Response(body, { headers: { "Content-Type": "text/event-stream" } }), push: (t: string) => push(t), finish: () => finish() };
}

async function readAll(response: Response): Promise<string> {
	return await response.text();
}

describe("hosted SSE drain", () => {
	it("the drain's close writes the reconnect event, then ends the stream", async () => {
		const src = source();
		const wrapped = hostedSseResponse("u1", src.response);
		src.push('data: {"type":"agent_start"}\n\n');
		const text = readAll(wrapped);
		await new Promise((r) => setTimeout(r, 5));
		assert.equal(hasSseClients("u1"), true);
		assert.equal(closeSseClients(), 1);
		const out = await text;
		assert.equal(RECONNECT_FRAME, "event: reconnect\ndata: {}\n\n");
		assert.ok(out.startsWith('data: {"type":"agent_start"}\n\n'));
		assert.ok(out.endsWith(RECONNECT_FRAME), JSON.stringify(out));
		assert.equal(hasSseClients("u1"), false);
	});

	it("a stream that ends on its own carries no reconnect event", async () => {
		const src = source();
		const wrapped = hostedSseResponse("u2", src.response);
		src.push("data: [DONE]\n\n");
		src.finish();
		const out = await readAll(wrapped);
		assert.equal(out, "data: [DONE]\n\n");
		assert.equal(hasSseClients("u2"), false);
	});

	it("GET /api/events (eventsResponse) is registered with the drain and gets the reconnect event", async () => {
		process.env.ORBITUTOR_HOSTED = "1";
		const response = asUser("u3", () => eventsResponse());
		const text = readAll(response);
		await new Promise((r) => setTimeout(r, 5));
		assert.equal(hasSseClients("u3"), true);
		closeSseClients("u3");
		assert.ok((await text).endsWith(RECONNECT_FRAME));
	});

	it("GET /api/chats/[id]/stream (turnStreamResponse) is registered with the drain and gets the reconnect event", async () => {
		process.env.ORBITUTOR_HOSTED = "1";
		const src = source();
		const response = asUser("u4", () => turnStreamResponse(src.response));
		const text = readAll(response);
		await new Promise((r) => setTimeout(r, 5));
		assert.equal(hasSseClients("u4"), true);
		closeSseClients("u4");
		assert.ok((await text).endsWith(RECONNECT_FRAME));
	});

	it("desktop: turnStreamResponse returns the source untouched", () => {
		delete process.env.ORBITUTOR_HOSTED;
		const src = source();
		assert.equal(turnStreamResponse(src.response), src.response);
	});
});
