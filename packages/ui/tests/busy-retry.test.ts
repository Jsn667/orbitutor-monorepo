import assert from "node:assert/strict";
import { it } from "node:test";
import { BUSY_RETRY_ATTEMPTS, installBusyRetry, withBusyRetry } from "../src/lib/busy-retry.ts";

const ORIGIN = "https://app.example";
const busy = () => Response.json({ error: "OrbiTutor is busy. Retrying…" }, { status: 503, headers: { "Retry-After": "2" } });

function scripted(responses: Array<() => Response>) {
	const calls: string[] = [];
	const fetchImpl = (async (input: RequestInfo | URL) => {
		calls.push(String(input));
		return (responses.shift() ?? (() => Response.json({ ok: true })))();
	}) as typeof fetch;
	return { calls, fetchImpl };
}

it("retries a busy 503 (Retry-After) after the advertised delay, then returns the success", async () => {
	const { calls, fetchImpl } = scripted([busy, busy]);
	const slept: number[] = [];
	const f = withBusyRetry(fetchImpl, { origin: ORIGIN, sleep: async (ms) => { slept.push(ms); } });
	const res = await f("/api/chats", { method: "POST", body: "{}" });
	assert.equal(res.status, 200);
	assert.equal(calls.length, 3);
	assert.deepEqual(slept, [2000, 2000]);
});

it("surfaces the busy message only after the retries keep failing", async () => {
	const { calls, fetchImpl } = scripted(Array.from({ length: 10 }, () => busy));
	const f = withBusyRetry(fetchImpl, { origin: ORIGIN, sleep: async () => {} });
	const res = await f("/api/chats");
	assert.equal(res.status, 503);
	assert.equal(calls.length, BUSY_RETRY_ATTEMPTS);
	assert.deepEqual(await res.json(), { error: "OrbiTutor is busy. Retrying…" });
});

it("never retries app-level 503s, other origins, non-API paths or stream bodies", async () => {
	const appLevel = () => Response.json({ code: "models_not_configured" }, { status: 503 });
	for (const [target, init] of [
		["/api/chat", undefined],
		["https://other.example/api/chat", undefined],
		["/sign-in", undefined],
		["/api/uploads/finalize", { method: "POST", body: new ReadableStream() }],
	] as const) {
		const { calls, fetchImpl } = scripted([target === "/api/chat" ? appLevel : busy, busy]);
		const f = withBusyRetry(fetchImpl, { origin: ORIGIN, sleep: async () => {} });
		assert.equal((await f(target, init as RequestInit | undefined)).status, 503, target);
		assert.equal(calls.length, 1, target);
	}
});

it("stops waiting when the caller aborts", async () => {
	const { fetchImpl } = scripted([busy, busy]);
	const controller = new AbortController();
	const f = withBusyRetry(fetchImpl, { origin: ORIGIN });
	const pending = f("/api/chats", { signal: controller.signal });
	setTimeout(() => controller.abort(new Error("left")), 10);
	await assert.rejects(pending, /left/);
});

it("installBusyRetry wraps a window's fetch once", () => {
	const { fetchImpl } = scripted([]);
	const target = { fetch: fetchImpl, location: { origin: ORIGIN } };
	installBusyRetry(target);
	const wrapped = target.fetch;
	assert.notEqual(wrapped, fetchImpl);
	installBusyRetry(target);
	assert.equal(target.fetch, wrapped);
});

it("installBusyRetry leaves a window without fetch or origin alone", () => {
	const bare: { fetch?: typeof fetch; location?: { origin?: string } } = {};
	assert.doesNotThrow(() => installBusyRetry(bare));
	assert.equal(bare.fetch, undefined);
});
