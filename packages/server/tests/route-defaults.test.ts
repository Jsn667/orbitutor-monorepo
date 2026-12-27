/**
 * The routes with the package's defaults (the desktop's): an unknown id gets
 * the route's own answer (the ownership gates all pass), and the dictation
 * token route says where the Deepgram key goes. Moved from the web app's
 * tests when its hooks became unconditional: there, both are the web app's
 * (404 for another user's id; the provider-key envelope).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-route-defaults-"));
process.env.HOME = path.join(directory, "home");
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.DEEPGRAM_API_KEY;
fs.mkdirSync(process.env.HOME, { recursive: true });
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const chat = await import("#server/routes/chats/[id].ts");
const sideChats = await import("#server/routes/chats/[id]/side-chats.ts");
const sideStop = await import("#server/routes/chats/[id]/side-chats/[threadId]/stop.ts");
const folder = await import("#server/routes/graph/sources/folders/[id].ts");
const stt = await import("#server/routes/stt/token.ts");
const abort = await import("#server/routes/activity/abort.ts");

type Params<T> = { params: Promise<T> };
const p = <T>(value: T): Params<T> => ({ params: Promise.resolve(value) });
const req = (url: string, init: RequestInit = {}) => new Request(`http://127.0.0.1:3000${url}`, init);

describe("route defaults (desktop)", () => {
	it("an unknown id keeps the route's own responses", async () => {
		const bad = await chat.DELETE(req("/api/chats/nope", { method: "DELETE" }), p({ id: "nope" }));
		assert.equal(bad.status, 400);
		assert.deepEqual(await bad.json(), { error: 'mode is required and must be "preserve-graph" or "delete-nodes"', code: "bad_mode" });
		const stop = await sideStop.POST(req("/api/chats/nope/side-chats/t1/stop", { method: "POST" }), p({ id: "nope", threadId: "t1" }));
		assert.equal(stop.status, 409);
		assert.deepEqual(await stop.json(), { error: "No side answer is running" });
		const side = await sideChats.POST(req("/api/chats/nope/side-chats", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }), p({ id: "nope" }));
		assert.equal(side.status, 400);
		const removed = await folder.DELETE(req("/api/graph/sources/folders/nope", { method: "DELETE" }), p({ id: "nope" }));
		assert.equal(removed.status, 400);
	});

	it("the abort route keeps its outcomes (an unknown chat's turn is 409, extraction is 200)", async () => {
		const post = (body: unknown) => abort.POST(new Request("http://localhost/api/activity/abort", { method: "POST", body: JSON.stringify(body) }));
		assert.equal((await post({ kind: "turn", id: "chat_nowhere" })).status, 409);
		assert.equal((await post({ kind: "extraction", id: "chat_nowhere" })).status, 200);
	});

	it("dictation: a refusal of Deepgram gives the status only, because the body can have the key", async (t) => {
		fs.writeFileSync(process.env.LH_AUTH_FILE!, JSON.stringify({ DEEPGRAM_API_KEY: "d".repeat(40) }));
		t.after(() => fs.rmSync(process.env.LH_AUTH_FILE!));
		t.mock.method(globalThis, "fetch", async () => new Response(`Invalid credentials: ${"d".repeat(40)}`, { status: 401 }));
		const res = await stt.GET();
		assert.equal(res.status, 502);
		assert.deepEqual(await res.json(), { message: "Deepgram token grant failed (401)." });
	});

	it("dictation without a Deepgram key: 503 that says where the key goes", async () => {
		const res = await stt.GET();
		assert.equal(res.status, 503);
		assert.deepEqual(await res.json(), { message: "No DEEPGRAM_API_KEY — add it to auth.json (desktop) or .env.local (dev)." });
	});
});
