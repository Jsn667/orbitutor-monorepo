/**
 * The replay router against two dummy HTTP servers standing in for
 * machines A and B. Each dummy answers through a per-test handler and
 * records what it received.
 */
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { expect, test } from "@playwright/test";
import { FLY } from "../contracts.ts";
import { parseFlyReplay, startReplayRouter, type ReplayRouter } from "../stack/replay-router.ts";
import { freePort } from "../stack/ports.ts";

interface Received {
	method: string;
	url: string;
	headers: http.IncomingHttpHeaders;
	body: Buffer;
}
type Handler = (req: Received, res: http.ServerResponse) => void;

interface Dummy {
	id: string;
	port: number;
	received: Received[];
	handler: Handler;
	close(): Promise<void>;
}

async function dummy(id: string): Promise<Dummy> {
	const sockets = new Set<Socket>();
	const d: Dummy = {
		id,
		port: 0,
		received: [],
		handler: (_req, res) => res.end(`hello from ${id}`),
		close: () =>
			new Promise((resolve) => {
				for (const s of sockets) s.destroy();
				server.close(() => resolve());
			}),
	};
	const server = http.createServer((req, res) => {
		const parts: Buffer[] = [];
		req.on("data", (c: Buffer) => parts.push(c));
		req.on("end", () => {
			const rec = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: Buffer.concat(parts) };
			d.received.push(rec);
			d.handler(rec, res);
		});
	});
	server.on("connection", (s) => {
		sockets.add(s);
		s.on("close", () => sockets.delete(s));
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
	d.port = (server.address() as AddressInfo).port;
	return d;
}

let a: Dummy;
let b: Dummy;
let router: ReplayRouter;

test.beforeEach(async () => {
	[a, b] = await Promise.all([dummy("a"), dummy("b")]);
	router = await startReplayRouter({ targets: [a, b].map((d) => ({ id: d.id, port: d.port })), picker: () => "a" });
});
test.afterEach(async () => {
	await router.close();
	await Promise.all([a.close().catch(() => undefined), b.close().catch(() => undefined)]);
});

const replayTo = (target: string, extra = "") => (_req: Received, res: http.ServerResponse) => {
	res.writeHead(204, { [FLY.replay]: `instance=${target}${extra}` });
	res.end();
};

test("parseFlyReplay reads instance, state, timeout and fallback", () => {
	expect(parseFlyReplay("instance=abc;timeout=5s;fallback=force_self")).toEqual({ instance: "abc", timeout: "5s", fallback: "force_self" });
	expect(parseFlyReplay(" instance = x ; state=a=b ; elsewhere=true")).toEqual({ instance: "x", state: "a=b", elsewhere: true });
});

test("forwards method, path, headers and body, and says who served it", async () => {
	a.handler = (req, res) => res.end(JSON.stringify({ method: req.method, url: req.url, body: req.body.toString() }));
	const res = await fetch(`${router.url}/api/x?q=1`, { method: "POST", headers: { "content-type": "application/json", cookie: "s=1" }, body: '{"k":1}' });
	expect(res.status).toBe(200);
	expect(await res.json()).toEqual({ method: "POST", url: "/api/x?q=1", body: '{"k":1}' });
	expect(res.headers.get("x-e2e-served-by")).toBe("a");
	expect(a.received[0]!.headers.cookie).toBe("s=1");
	expect(a.received[0]!.headers["x-forwarded-for"]).toBeTruthy();
	expect(a.received[0]!.headers["fly-client-ip"]).toBeTruthy();
	expect(a.received[0]!.headers[FLY.replaySrc]).toBeUndefined();
	expect(b.received).toHaveLength(0);
});

test("honours fly-replay: re-sends the request to the named instance with fly-replay-src", async () => {
	a.handler = replayTo("b", ";state=lease-check;timeout=5s;fallback=force_self");
	b.handler = (req, res) => res.end(`b got ${req.body.toString()}`);
	const res = await fetch(`${router.url}/api/chats`, { method: "POST", body: "payload" });
	expect(res.status).toBe(200);
	expect(await res.text()).toBe("b got payload");
	expect(res.headers.get(FLY.replay)).toBeNull();
	expect(res.headers.get("x-e2e-served-by")).toBe("b");
	expect(res.headers.get("x-e2e-route")).toBe("a>b");
	const src = String(b.received[0]!.headers[FLY.replaySrc]);
	expect(src).toMatch(/^instance=a;region=[^;]+;t=\d+;state=lease-check$/);
	expect(router.log.at(-1)!.hops.map((h) => [h.instance, h.replayTo])).toEqual([
		["a", "b"],
		["b", undefined],
	]);
});

test("a replayed body over 1 MB gets a 502; exactly 1 MB is replayed", async () => {
	a.handler = replayTo("b");
	const big = await fetch(`${router.url}/api/import`, { method: "POST", body: Buffer.alloc(FLY.maxReplayBodyBytes + 1, 1) });
	expect(big.status).toBe(502);
	expect(big.headers.get("x-e2e-router")).toBe("replay-body-too-large");
	expect(b.received).toHaveLength(0);
	const ok = await fetch(`${router.url}/api/import`, { method: "POST", body: Buffer.alloc(FLY.maxReplayBodyBytes, 1) });
	expect(ok.status).toBe(200);
	expect(b.received[0]!.body.length).toBe(FLY.maxReplayBodyBytes);
});

test("a large body is fine when no replay is needed", async () => {
	a.handler = (req, res) => res.end(String(req.body.length));
	const res = await fetch(`${router.url}/api/import`, { method: "POST", body: Buffer.alloc(3 * 1024 * 1024, 1) });
	expect(await res.text()).toBe(String(3 * 1024 * 1024));
});

test("target down with fallback=force_self: back to the origin with fly-replay-failed", async () => {
	const deadPort = await freePort();
	router.setTargets([
		{ id: "a", port: a.port },
		{ id: "dead", port: deadPort },
	]);
	a.handler = (req, res) => {
		if (req.headers[FLY.replayFailed]) return void res.end(`a fell back: ${req.headers[FLY.replayFailed]}`);
		replayTo("dead", ";timeout=5s;fallback=force_self")(req, res);
	};
	const res = await fetch(`${router.url}/api/chats`, { method: "POST", body: "x" });
	expect(res.status).toBe(200);
	expect(await res.text()).toBe("a fell back: instance=dead;reason=no_candidate");
	expect(a.received[1]!.body.toString()).toBe("x");
	expect(res.headers.get("x-e2e-route")).toBe("a>a");
});

test("target down without a fallback is a 502", async () => {
	await b.close();
	a.handler = replayTo("b");
	const res = await fetch(`${router.url}/api/chats`);
	expect(res.status).toBe(502);
	expect(res.headers.get("x-e2e-router")).toBe("replay-target-unavailable");
});

test("an unknown replay target counts as down", async () => {
	a.handler = (req, res) => (req.headers[FLY.replayFailed] ? res.end("fallback") : replayTo("nope", ";fallback=force_self")(req, res));
	expect(await (await fetch(`${router.url}/`)).text()).toBe("fallback");
});

test("10 replays are allowed, the 11th is a 502", async () => {
	let replays = 0;
	let limit = FLY.maxReplays;
	const pingPong = (other: string) => (req: Received, res: http.ServerResponse) => {
		if (replays < limit) {
			replays++;
			return replayTo(other)(req, res);
		}
		res.end(`done after ${replays}`);
	};
	a.handler = pingPong("b");
	b.handler = pingPong("a");
	const ok = await fetch(`${router.url}/`);
	expect(await ok.text()).toBe(`done after ${FLY.maxReplays}`);

	replays = 0;
	limit = FLY.maxReplays + 1;
	const capped = await fetch(`${router.url}/`);
	expect(capped.status).toBe(502);
	expect(capped.headers.get("x-e2e-router")).toBe("too-many-replays");
});

test("a dead first-choice machine is skipped, like Fly's balancer", async () => {
	await a.close();
	const res = await fetch(`${router.url}/`);
	expect(await res.text()).toBe("hello from b");
	expect(router.log.at(-1)!.hops[0]).toEqual({ instance: "a", status: "down" });
});

test("no live machine is a 503", async () => {
	await Promise.all([a.close(), b.close()]);
	const res = await fetch(`${router.url}/`);
	expect(res.status).toBe(503);
});

test("fly-force-instance-id picks the machine", async () => {
	const res = await fetch(`${router.url}/`, { headers: { [FLY.forceInstance]: "b" } });
	expect(await res.text()).toBe("hello from b");
});

test("round-robin spreads requests when no picker is set", async () => {
	router.setPicker(undefined);
	const served = new Set<string>();
	for (let i = 0; i < 4; i++) served.add((await fetch(`${router.url}/`)).headers.get("x-e2e-served-by")!);
	expect([...served].sort()).toEqual(["a", "b"]);
});

test("streams responses (SSE) without buffering, also after a replay", async () => {
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	a.handler = replayTo("b");
	b.handler = (_req, res) => {
		res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform" });
		res.write(": ping\n\n");
		void gate.then(() => res.end("data: done\n\n"));
	};
	const res = await fetch(`${router.url}/api/events`);
	expect(res.headers.get("content-type")).toBe("text/event-stream");
	const reader = res.body!.getReader();
	const first = await reader.read();
	expect(new TextDecoder().decode(first.value)).toBe(": ping\n\n");
	release();
	let rest = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		rest += new TextDecoder().decode(value);
	}
	expect(rest).toBe("data: done\n\n");
});
