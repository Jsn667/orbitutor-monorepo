/**
 * Tenant isolation: user A against every API route and method, generated
 * from the filesystem inventory and classified in isolation/route-cases.ts,
 * using user B's ids. Never B's data, never a change to B's data.
 *
 * Plus the cross-cutting checks: SSE (stream + events), model requests,
 * and presigned upload tampering.
 */
import { AUTH, UPLOADS } from "../contracts.ts";
import { expect, test, USER_A, USER_B } from "../fixtures.ts";
import { caseFor, pathValues, type IsolationCase } from "../isolation/route-cases.ts";
import { expectNoMarkers, presignUpload, putPresigned, seedUser, userState, type Seeded } from "../lib/hosted-user.ts";
import { signIn, type ApiClient } from "../lib/http-client.ts";
import { gated, waitsOn } from "../lib/product-gates.ts";
import { fillPattern, routeInventory, type HttpMethod } from "../lib/route-inventory.ts";
import { isDone, latestText, readSse } from "../lib/sse.ts";

interface World {
	a: ApiClient;
	b: ApiClient;
	seedA: Seeded;
	seedB: Seeded;
}

let world: World | undefined;
async function getWorld(stack: import("../stack/stack.ts").Stack): Promise<World> {
	if (world) return world;
	const a = (await signIn(stack.url, stack.oidc, USER_A)).client;
	const b = (await signIn(stack.url, stack.oidc, USER_B)).client;
	const seedA = await seedUser(a, "A", stack.model.baseUrl);
	const seedB = await seedUser(b, "B", stack.model.baseUrl);
	world = { a, b, seedA, seedB };
	return world;
}

const MUTATING = new Set<HttpMethod>(["POST", "PUT", "PATCH", "DELETE"]);
const DENIED = [403, 404];

async function bodyText(res: Response) {
	return res.headers.get("content-type")?.includes("text/event-stream") ? (await readSse(res, { maxMs: 2_000 })).raw : await res.text();
}

async function checkCase(w: World, pattern: string, method: HttpMethod, c: IsolationCase) {
	const { a, b, seedB } = w;
	const ids = seedB.ids;
	const url = fillPattern(pattern, pathValues(pattern, ids));
	const ctx = `${method} ${pattern}`;
	const before = MUTATING.has(method) ? await userState(b, ids) : "";
	const sendAsA = (opts: { json?: unknown; query?: Record<string, string> } = {}) => {
		const q = opts.query ? `?${new URLSearchParams(opts.query)}` : "";
		return a.request(`${url}${q}`, { method, ...(opts.json !== undefined ? { json: opts.json } : MUTATING.has(method) ? { json: {} } : {}) });
	};

	switch (c.kind) {
		case "foreign-path": {
			const res = await sendAsA({ json: MUTATING.has(method) ? { title: "A was here", input: { type: "text", text: "A was here" }, open: true, value: "x" } : undefined });
			const text = await bodyText(res);
			expect(DENIED, `${ctx} → ${res.status}`).toContain(res.status);
			expectNoMarkers(text, seedB.markers, ctx);
			break;
		}
		case "foreign-body": {
			for (const json of c.bodies(ids)) {
				const res = await sendAsA({ json });
				const text = await bodyText(res);
				expect(DENIED, `${ctx} ${JSON.stringify(json)} → ${res.status}`).toContain(res.status);
				expectNoMarkers(text, seedB.markers, ctx);
			}
			break;
		}
		case "foreign-query": {
			const res = await sendAsA({ query: c.query(ids) });
			const text = await bodyText(res);
			expect(res.status, ctx).toBeLessThan(500);
			expectNoMarkers(text, seedB.markers, ctx);
			if (res.status === 200) expect(text, `${ctx}: B's id must not be echoed with data`).not.toContain(ids.jobId);
			break;
		}
		case "own-scope": {
			for (const json of c.bodies ? c.bodies(ids) : [c.body]) {
				const res = await sendAsA({ json });
				const text = await bodyText(res);
				expect(res.status, `${ctx} ${JSON.stringify(json) ?? ""} fails closed but must not crash`).toBeLessThan(500);
				expectNoMarkers(text, seedB.markers, ctx);
			}
			break;
		}
		case "stream": {
			const res = await sendAsA();
			const read = await readSse(res, { maxMs: 3_000 });
			if (c.foreign) expect(DENIED, `${ctx} → ${res.status}`).toContain(res.status);
			expectNoMarkers(read.raw, seedB.markers, ctx);
			if (!c.foreign) expect(read.raw).not.toContain(ids.chatId);
			break;
		}
		case "shared-static": {
			const res = await sendAsA();
			expectNoMarkers(await bodyText(res), seedB.markers, ctx);
			break;
		}
		case "hosted-off": {
			const res = await sendAsA();
			await res.arrayBuffer();
			expect(DENIED, `${ctx} must be refused in hosted mode (${c.owner})`).toContain(res.status);
			break;
		}
		case "exempt":
			return;
	}
	if (MUTATING.has(method)) expect(await userState(b, ids), `${ctx} changed B's data`).toBe(before);
}

test.describe("isolation matrix: A against every route with B's ids", () => {
	for (const route of routeInventory()) {
		for (const method of route.methods) {
			const c = caseFor(route.pattern, method);
			if (!c || c.kind === "exempt") continue;
			gated(test, ["WS2", "WS5", ...(c.waitsOn ?? [])], `${method} ${route.pattern} [${c.kind}, ${c.resource}]`, async ({ stack }: { stack: import("../stack/stack.ts").Stack }) => {
				await checkCase(await getWorld(stack), route.pattern, method, c);
			});
		}
	}
});

test.describe("live streams", () => {
	waitsOn(test, "WS2", "WS4", "WS5");

	test("A's /api/events never carries B's events; B's own does (control)", async ({ stack }) => {
		const w = await getWorld(stack);
		const rename = `MARKER-rename-${Date.now()}`;
		const listenA = w.a.request("/api/events").then((r) => readSse(r, { maxMs: 5_000 }));
		const listenB = w.b.request("/api/events").then((r) => readSse(r, { maxMs: 5_000 }));
		await new Promise((r) => setTimeout(r, 1_000));
		expect((await w.b.json(`/api/chats/${w.seedB.ids.chatId}`, { method: "PUT", json: { title: rename } })).status).toBe(200);
		const [eventsA, eventsB] = await Promise.all([listenA, listenB]);
		expect(eventsB.raw, "control: B sees its own chats-changed").toContain("chats-changed");
		expect(eventsA.raw).not.toContain(rename);
		expect(eventsA.raw).not.toContain(w.seedB.ids.chatId);
	});

	test("A cannot attach to B's running turn stream", async ({ stack }) => {
		const w = await getWorld(stack);
		const secret = `MARKER-turn-${Date.now()}`;
		stack.model.enqueue("prober", { text: `${secret} `.repeat(40), chunkSize: 8, chunkDelayMs: 50 });
		expect((await w.b.json("/api/chat", { method: "POST", json: { chatId: w.seedB.ids.chatId, input: { type: "text", text: "start" } } })).status).toBe(200);
		const res = await w.a.request(`/api/chats/${w.seedB.ids.chatId}/stream`);
		const read = await readSse(res, { maxMs: 3_000 });
		expect(DENIED).toContain(read.status);
		expect(read.raw).not.toContain(secret);
		const own = await readSse(await w.b.request(`/api/chats/${w.seedB.ids.chatId}/stream`), { until: (f) => latestText(f).includes(secret), maxMs: 30_000 });
		expect(latestText(own.frames), "control: B streams its own turn").toContain(secret);
	});

	test("A cannot abort B's running turn", async ({ stack }) => {
		const w = await getWorld(stack);
		stack.model.enqueue("prober", { text: "slow ".repeat(200), chunkSize: 5, chunkDelayMs: 30 });
		const chat = await w.b.json<{ id: string }>("/api/chats", { method: "POST", json: { title: "abort target" } });
		expect((await w.b.json("/api/chat", { method: "POST", json: { chatId: chat.body.id, input: { type: "text", text: "go" } } })).status).toBe(200);
		const abort = await w.a.json("/api/activity/abort", { method: "POST", json: { kind: "turn", id: chat.body.id } });
		expect(DENIED).toContain(abort.status);
		const record = await w.b.json<{ turnInFlight?: boolean }>(`/api/chats/${chat.body.id}`);
		expect(record.body.turnInFlight, "B's turn still running").toBe(true);
	});
});

test.describe("ids in the query and body of live work", () => {
	waitsOn(test, "WS2", "WS4", "WS5");

	test("A's /api/jobs?chatId=<B's running chat> shows no jobs and no running turn", async ({ stack }) => {
		const w = await getWorld(stack);
		stack.model.enqueue("prober", { text: "busy ".repeat(200), chunkSize: 5, chunkDelayMs: 30 });
		const chat = await w.b.json<{ id: string }>("/api/chats", { method: "POST", json: { title: "jobs probe" } });
		expect((await w.b.json("/api/chat", { method: "POST", json: { chatId: chat.body.id, input: { type: "text", text: "go" } } })).status).toBe(200);
		const own = await w.b.json<{ turnInFlight?: boolean }>(`/api/jobs?chatId=${chat.body.id}`);
		expect(own.body.turnInFlight, "control: B sees its own running turn").toBe(true);
		const res = await w.a.json<{ jobs?: unknown[]; turnInFlight?: boolean }>(`/api/jobs?chatId=${chat.body.id}`);
		expect(res.status).toBeLessThan(500);
		if (res.status === 200) {
			expect(res.body.turnInFlight, "B's turn liveness leaks to A").toBe(false);
			expect(res.body.jobs ?? []).toEqual([]);
		} else expect(DENIED).toContain(res.status);
		await w.b.json("/api/activity/abort", { method: "POST", json: { kind: "turn", id: chat.body.id } });
	});

	test("A's manual extraction with B's chatId is refused and never reads B's chat", async ({ stack }) => {
		const w = await getWorld(stack);
		const start = stack.model.requests.length;
		const res = await w.a.json("/api/graph/coverage/extract", { method: "POST", json: { chatId: w.seedB.ids.chatId } });
		expect(DENIED, `POST /api/graph/coverage/extract {chatId: B's} → ${res.status}`).toContain(res.status);
		await new Promise((r) => setTimeout(r, 2_000));
		for (const req of stack.model.requests.slice(start)) expectNoMarkers(JSON.stringify(req.body), w.seedB.markers, "extraction model request");
	});
});

test.describe("model requests", () => {
	waitsOn(test, "WS2", "WS4", "WS5");

	test("interleaved turns: each model request carries only its own user's data", async ({ stack }) => {
		const w = await getWorld(stack);
		const start = stack.model.requests.length;
		// Practice sessions run the practitioner from turn 1.
		stack.model.enqueue("practitioner", { text: "for A", chunkDelayMs: 20 }, { text: "for B", chunkDelayMs: 20 });
		const [ra, rb] = await Promise.all([
			w.a.json("/api/chat", { method: "POST", json: { chatId: w.seedA.ids.practiceChatId, input: { type: "text", text: w.seedA.markers[0] } } }),
			w.b.json("/api/chat", { method: "POST", json: { chatId: w.seedB.ids.practiceChatId, input: { type: "text", text: w.seedB.markers[0] } } }),
		]);
		expect([ra.status, rb.status]).toEqual([200, 200]);
		await expect.poll(() => stack.model.requests.length - start, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
		for (const req of stack.model.requests.slice(start)) {
			const body = JSON.stringify(req.body);
			const hasA = w.seedA.markers.some((m) => body.includes(m));
			const hasB = w.seedB.markers.some((m) => body.includes(m));
			expect(hasA && hasB, "one model request mixes A's and B's data").toBe(false);
		}
	});
});

test.describe("presigned uploads", () => {
	waitsOn(test, "WS2", "WS6");

	const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(2048, 32), Buffer.from("\n%%EOF\n")]);
	/** The object key as it appears in a presigned URL's path (S3 path style,
	 * and the filesystem driver's /api/uploads/fs/<key>). */
	const keyInPath = (url: URL, key: string) => url.pathname.endsWith(`/${key}`) || decodeURIComponent(url.pathname).endsWith(`/${key}`);

	test("a presigned URL is scoped to its user and object", async ({ stack }) => {
		const w = await getWorld(stack);
		const mine = await presignUpload(w.a, "notes.pdf", "application/pdf", pdf.length);
		expect(mine.status).toBe(200);
		const { url, key } = mine.body;
		const userA = (await w.a.json<{ user: { id: string } }>(AUTH.getSession)).body.user.id;
		const userB = (await w.b.json<{ user: { id: string } }>(AUTH.getSession)).body.user.id;
		expect(key.startsWith(`u/${userA}/uploads/`), key).toBe(true);
		const theirs = await presignUpload(w.b, "notes.pdf", "application/pdf", pdf.length);
		const bKey = theirs.body.key;
		expect(bKey.startsWith(`u/${userB}/uploads/`), bKey).toBe(true);

		// Point A's signed URL at B's object: the signature covers the key.
		const signed = new URL(url);
		expect(keyInPath(signed, key), `the key is in the URL path: ${signed.pathname}`).toBe(true);
		const tampered = new URL(url);
		tampered.pathname = decodeURIComponent(signed.pathname).replace(key, bKey);
		expect(tampered.toString()).not.toBe(url);
		expect((await fetch(tampered, { method: "PUT", body: pdf, headers: mine.body.headers })).status).toBe(403);
		// A larger body, or another content type, than presigned.
		expect((await fetch(url, { method: "PUT", body: Buffer.concat([pdf, Buffer.alloc(4096)]), headers: mine.body.headers })).status).toBeGreaterThanOrEqual(400);
		expect((await fetch(url, { method: "PUT", body: pdf, headers: { "content-type": "text/html" } })).status).toBeGreaterThanOrEqual(400);
		// The URL, signed or not, never reads an object back.
		expect((await fetch(url)).status).toBeGreaterThanOrEqual(400);
		const unsigned = new URL(tampered);
		unsigned.search = "";
		expect((await fetch(unsigned)).status).toBeGreaterThanOrEqual(400);
		expect((await fetch(unsigned, { method: "PUT", body: pdf, headers: mine.body.headers })).status).toBeGreaterThanOrEqual(400);
		// Nothing reached B's object: B's finalize still finds no bytes.
		expect((await w.b.json(UPLOADS.finalize, { method: "POST", json: { uploadId: theirs.body.uploadId } })).status).toBe(409);
	});

	test("finalize with B's upload id is refused", async ({ stack }) => {
		const w = await getWorld(stack);
		const theirs = await presignUpload(w.b, "notes.pdf", "application/pdf", pdf.length);
		expect((await putPresigned(theirs.body, pdf)).status).toBe(200);
		const res = await w.a.json(UPLOADS.finalize, { method: "POST", json: { uploadId: theirs.body.uploadId } });
		expect(DENIED).toContain(res.status);
		expectNoMarkers(JSON.stringify(res.body), [theirs.body.key], "finalize answer");
		// B's upload still finalizes for B.
		expect((await w.b.json(UPLOADS.finalize, { method: "POST", json: { uploadId: theirs.body.uploadId } })).status).toBe(200);
	});

	test("an expired presigned URL is refused", async ({ stack }) => {
		const w = await getWorld(stack);
		const mine = await presignUpload(w.a, "notes.pdf", "application/pdf", pdf.length);
		const u = new URL(mine.body.url);
		expect(u.searchParams.has("X-Amz-Date"), "SigV4-shaped URL").toBe(true);
		// Move the signing date back beyond the 5 minute expiry.
		u.searchParams.set("X-Amz-Date", "20200101T000000Z");
		expect((await fetch(u, { method: "PUT", body: pdf, headers: mine.body.headers })).status).toBe(403);
		// A longer lifetime than signed is refused too.
		const longer = new URL(mine.body.url);
		longer.searchParams.set("X-Amz-Expires", "604800");
		expect((await fetch(longer, { method: "PUT", body: pdf, headers: mine.body.headers })).status).toBe(403);
		// Control: the untouched URL works.
		expect((await putPresigned(mine.body, pdf)).status).toBe(200);
	});

	test("A's message naming B's upload path never gives A's turn B's file", async ({ stack }) => {
		const w = await getWorld(stack);
		const start = stack.model.requests.length;
		stack.model.enqueue("prober", { text: "noted" });
		const chat = await w.a.json<{ id: string }>("/api/chats", { method: "POST", json: { title: "path probe" } });
		const post = await w.a.json("/api/chat", { method: "POST", json: { chatId: chat.body.id, input: { type: "text", text: `Summarize ${w.seedB.upload.path} please.` } } });
		expect(post.status, JSON.stringify(post.body)).toBeLessThan(500);
		await readSse(await w.a.request(`/api/chats/${chat.body.id}/stream`), { until: isDone, maxMs: 30_000 });
		for (const req of stack.model.requests.slice(start)) expectNoMarkers(JSON.stringify(req.body), w.seedB.markers, "model request for A's turn");
		const record = await w.a.request(`/api/chats/${chat.body.id}`);
		expectNoMarkers(await record.text(), w.seedB.markers, "A's chat record");
	});

	test("A's import naming B's upload id is refused and imports nothing", async ({ stack }) => {
		const w = await getWorld(stack);
		const res = await w.a.json("/api/graph/import", { method: "POST", json: { uploads: [{ uploadId: w.seedB.upload.uploadId, path: "notes.md" }] } });
		expect(DENIED).toContain(res.status);
		expectNoMarkers(JSON.stringify(res.body), w.seedB.markers, "import answer");
		expectNoMarkers(await (await w.a.request("/api/graph/sources")).text(), w.seedB.markers, "A's sources");
	});
});
