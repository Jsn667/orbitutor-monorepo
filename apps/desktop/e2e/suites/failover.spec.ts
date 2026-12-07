/**
 * Failover (WS3, spike ws03-fly-replay.md): one owner per user behind the
 * replay router; killing the owner hands the user to the other instance
 * within the lease TTL with every confirmed write intact; a restarted
 * machine (same FLY_MACHINE_ID, new boot_id) does not steal an unexpired
 * lease; SIGTERM drains and releases; SSE keepalive.
 */
import { AUTH, FLY, PG_ROLES, UPLOADS } from "../contracts.ts";
import { expect, test, USER_A } from "../fixtures.ts";
import { connectFakeModel, fakeByokKey, presignUpload, putPresigned } from "../lib/hosted-user.ts";
import { signIn, type ApiClient } from "../lib/http-client.ts";
import { waitsOn } from "../lib/product-gates.ts";
import { latestText, readSse } from "../lib/sse.ts";
import type { Stack } from "../stack/stack.ts";

/** The last bytes of a hosted SSE stream closed by a SIGTERM drain (WS15). */
const RECONNECT = "event: reconnect\ndata: {}\n\n";

const servedBy = (res: Response) => res.headers.get("x-e2e-served-by") ?? "";

async function userId(client: ApiClient): Promise<string> {
	const s = await client.json<{ user?: { id?: string } }>(AUTH.getSession);
	if (!s.body.user?.id) throw new Error(`no user id from get-session (${s.status})`);
	return s.body.user.id;
}

async function lease(stack: Stack, id: string) {
	const row = await stack.pg.sql(`SELECT machine_id || '|' || epoch || '|' || coalesce(boot_id, '') || '|' || (expires_at > now()) FROM user_leases WHERE user_id = '${id.replace(/'/g, "''")}'`, PG_ROLES.database);
	const [machine, epoch, bootId, live] = row.split("|");
	return { machine, epoch: Number(epoch), bootId, live: live === "t" || live === "true" };
}

/** Bring every instance back after a test that killed one. */
async function healStack(stack: Stack) {
	for (const instance of stack.instances) if (!instance.running()) await instance.start();
}

test.describe("leases and failover", () => {
	waitsOn(test, "WS2");
	test.describe.configure({ mode: "serial" });
	test.afterEach(async ({ stack }) => {
		test.setTimeout(300_000);
		await healStack(stack);
	});
	// Leave the stack as the suites after this one expect it: both dev
	// servers freshly booted together (a dev server restarted next to a
	// running one can leave open pages in Next's HMR reload loop).
	test.afterAll(async ({ stack }) => {
		test.setTimeout(300_000);
		for (const instance of stack.instances) await instance.stop(60_000);
		for (const instance of stack.instances) await instance.start();
	});

	test("one owner serves the user, whichever machine the request lands on", async ({ stack }) => {
		const { client } = await signIn(stack.url, stack.oidc, USER_A);
		stack.router.setPicker(undefined); // round-robin first hops
		const served = new Set<string>();
		for (let i = 0; i < 20; i++) {
			const res = await client.request("/api/chats");
			await res.arrayBuffer();
			expect(res.status).toBe(200);
			served.add(servedBy(res));
		}
		expect(served.size, `served by ${[...served].join(", ")}`).toBe(1);
		const owner = [...served][0]!;
		const l = await lease(stack, await userId(client));
		expect(l.machine).toBe(owner);
		expect(l.live).toBe(true);
		expect(l.bootId, "leases carry a per-process boot_id").not.toBe("");
		// Half the first hops landed on the non-owner and were replayed.
		expect(stack.router.log.slice(-20).some((r) => r.hops.some((h) => h.replayTo === owner))).toBe(true);
	});

	test("killing the owner hands the user over within the lease TTL, confirmed data intact", async ({ stack }) => {
		test.setTimeout(180_000);
		const { client } = await signIn(stack.url, stack.oidc, USER_A);
		const title = `failover-${Date.now()}`;
		const created = await client.json<{ id: string }>("/api/chats", { method: "POST", json: { title } });
		expect(created.status).toBe(200);
		const renamed = `${title}-renamed`;
		expect((await client.json(`/api/chats/${created.body.id}`, { method: "PUT", json: { title: renamed } })).status).toBe(200);
		const appearance = await client.json<Record<string, unknown>>("/api/settings");
		expect(appearance.status).toBe(200);
		const owner = servedBy(await client.request("/api/chats"));
		const id = await userId(client);
		const before = await lease(stack, id);

		const killedAt = Date.now();
		await stack.instance(owner).kill();
		let took = -1;
		let survivor = "";
		while (Date.now() - killedAt < FLY.leaseTtlMs + 15_000) {
			const res = await client.request("/api/chats").catch(() => undefined);
			if (res) await res.arrayBuffer();
			if (res?.status === 200) {
				took = Date.now() - killedAt;
				survivor = servedBy(res);
				break;
			}
			if (res) expect([200, 502, 503], `unexpected status during takeover`).toContain(res.status);
			await new Promise((r) => setTimeout(r, 250));
		}
		expect(took, "takeover happened").toBeGreaterThanOrEqual(0);
		expect(took, `takeover took ${took} ms`).toBeLessThanOrEqual(FLY.leaseTtlMs + 1_000);
		expect(survivor).not.toBe(owner);

		const after = await lease(stack, id);
		expect(after.machine).toBe(survivor);
		expect(after.epoch).toBeGreaterThan(before.epoch);
		const record = await client.json<{ title?: string }>(`/api/chats/${created.body.id}`);
		expect(record.status).toBe(200);
		expect(record.body.title).toBe(renamed);
		expect((await client.json("/api/settings")).body).toEqual(appearance.body);
	});

	test.describe("mid-turn", () => {
		waitsOn(test, "WS4");
		test("killing the owner mid-turn loses only the in-flight turn; the chat recovers", async ({ stack }) => {
			test.setTimeout(180_000);
			const { client } = await signIn(stack.url, stack.oidc, USER_A);
			await connectFakeModel(client, stack.model.baseUrl, fakeByokKey("failover"));
			const chat = await client.json<{ id: string }>("/api/chats", { method: "POST", json: { title: "mid-turn" } });
			stack.model.enqueue("prober", { text: "tides ".repeat(400), chunkSize: 6, chunkDelayMs: 40 });
			expect((await client.json("/api/chat", { method: "POST", json: { chatId: chat.body.id, input: { type: "text", text: "Teach me tides." } } })).status).toBe(200);
			const stream = await client.request(`/api/chats/${chat.body.id}/stream`);
			await readSse(stream, { until: (f) => f.length >= 5, maxMs: 30_000 });
			await stack.instance(servedBy(stream)).kill();

			await expect
				.poll(async () => (await client.json<{ turnInFlight?: boolean }>(`/api/chats/${chat.body.id}`)).body.turnInFlight, { timeout: FLY.leaseTtlMs + 60_000, intervals: [1_000] })
				.toBe(false);
			const record = await client.json<{ messages?: Array<{ role: string }> }>(`/api/chats/${chat.body.id}`);
			expect(record.body.messages?.some((m) => m.role === "user"), "the confirmed user message survived").toBe(true);
		});
	});

	test("a restarted machine (same FLY_MACHINE_ID, new boot_id) does not steal an unexpired lease", async ({ stack }) => {
		test.setTimeout(240_000);
		const { client } = await signIn(stack.url, stack.oidc, USER_A);
		const owner = servedBy(await client.request("/api/chats"));
		const other = stack.instances.find((i) => i.id !== owner)!;
		const id = await userId(client);
		const before = await lease(stack, id);
		await other.kill();
		await other.start();
		stack.router.setPicker(() => other.id);
		for (let i = 0; i < 5; i++) expect(servedBy(await client.request("/api/chats"))).toBe(owner);
		const after = await lease(stack, id);
		expect(after.machine).toBe(owner);
		expect(after.bootId).toBe(before.bootId);
		stack.router.setPicker(undefined);
	});

	test("a restarted owner (same machine id, empty memory) counts as stale and reloads from Postgres", async ({ stack }) => {
		test.setTimeout(240_000);
		const { client } = await signIn(stack.url, stack.oidc, USER_A);
		const title = `restart-${Date.now()}`;
		const created = await client.json<{ id: string }>("/api/chats", { method: "POST", json: { title } });
		const owner = stack.instance(servedBy(await client.request("/api/chats")));
		const before = await lease(stack, await userId(client));
		await owner.kill();
		await owner.start();
		await expect.poll(async () => (await client.request(`/api/chats/${created.body.id}`)).status, { timeout: FLY.leaseTtlMs + 15_000 }).toBe(200);
		const after = await lease(stack, await userId(client));
		expect(after.bootId).not.toBe(before.bootId);
		expect(after.epoch).toBeGreaterThan(before.epoch);
		expect((await client.json<{ title?: string }>(`/api/chats/${created.body.id}`)).body.title).toBe(title);
	});

	test("SIGTERM drains: lease released at once, the other machine serves without waiting for the TTL, /api/events ends with a reconnect event", async ({ stack }) => {
		test.setTimeout(240_000);
		const { client } = await signIn(stack.url, stack.oidc, USER_A);
		const owner = servedBy(await client.request("/api/chats"));
		const events = client.request("/api/events").then((r) => readSse(r, { maxMs: 90_000 }));
		await new Promise((r) => setTimeout(r, 500));
		const t0 = Date.now();
		await stack.instance(owner).stop(60_000);
		const res = await client.request("/api/chats");
		await res.arrayBuffer();
		expect(res.status).toBe(200);
		expect(servedBy(res)).not.toBe(owner);
		expect(Date.now() - t0, "no TTL wait after a clean drain").toBeLessThan(FLY.leaseTtlMs);
		const sse = await events;
		expect(sse.ended, "SSE clients are closed so they reconnect").toBe(true);
		expect(sse.raw.endsWith(RECONNECT), `events stream tail: ${JSON.stringify(sse.raw.slice(-80))}`).toBe(true);
	});

	test("SSE keepalive: a `: ping` comment at least every 15 s, no-transform caching", async ({ stack }) => {
		test.setTimeout(60_000);
		const { client } = await signIn(stack.url, stack.oidc, USER_A);
		const res = await client.request("/api/events");
		expect(res.headers.get("cache-control") ?? "").toContain("no-transform");
		expect(res.headers.get("cache-control") ?? "").toContain("no-cache");
		const read = await readSse(res, { maxMs: FLY.ssePingMs * 2 + 3_000 });
		const pings = read.comments.filter((c) => c.text === "ping");
		expect(pings.length, `pings at ${pings.map((p) => Math.round(p.atMs)).join(", ")} ms`).toBeGreaterThanOrEqual(2);
		expect(pings[0]!.atMs).toBeLessThanOrEqual(FLY.ssePingMs + 2_000);
		for (let i = 1; i < pings.length; i++) expect(pings[i]!.atMs - pings[i - 1]!.atMs).toBeLessThanOrEqual(FLY.ssePingMs + 2_000);
	});

	test.describe("large bodies", () => {
		waitsOn(test, "WS6");
		test("a non-owner never needs a replayed body over 1 MB: large uploads go through presigned PUT", async ({ stack }) => {
			const { client } = await signIn(stack.url, stack.oidc, USER_A);
			const owner = servedBy(await client.request("/api/chats"));
			const other = stack.instances.find((i) => i.id !== owner)!;
			stack.router.setPicker(() => other.id);
			try {
				const size = 2 * 1024 * 1024;
				const presign = await presignUpload(client, "big.pdf", "application/pdf", size);
				expect(presign.status).toBe(200);
				const url = new URL(presign.body.url);
				if (url.origin !== new URL(stack.url).origin) return; // S3 / MinIO: the PUT never touches the app
				// Filesystem driver: the PUT goes through the router to the
				// non-owner and is served there, never replayed (a replayed
				// body over 1 MB would get a 502).
				const body = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(size - 16, 32), Buffer.from("\n%%EOF\n")]);
				expect(body.length).toBe(size);
				const put = await putPresigned(presign.body, body);
				expect(put.status, await put.clone().text()).toBe(200);
				expect(put.headers.get("x-e2e-route"), "served by the first machine, no replay").toBe(other.id);
				const done = await client.json(UPLOADS.finalize, { method: "POST", json: { uploadId: presign.body.uploadId } });
				expect(done.status, "the owner finds the bytes the other machine stored (shared blob store)").toBe(200);
			} finally {
				stack.router.setPicker(undefined);
			}
		});
	});
	// Last in the serial describe: a failure here skips nothing else.
	test("SIGTERM drain with a turn running: the turn finishes and is flushed, the events stream ends with a reconnect event", async ({ stack }) => {
		test.setTimeout(240_000);
		const { client } = await signIn(stack.url, stack.oidc, USER_A);
		await connectFakeModel(client, stack.model.baseUrl, fakeByokKey("drain"));
		const chat = await client.json<{ id: string }>("/api/chats", { method: "POST", json: { title: "drain" } });
		const owner = servedBy(await client.request(`/api/chats/${chat.body.id}`));
		// A turn that is still streaming when SIGTERM arrives (about 4 s).
		const reply = "drained ".repeat(50);
		stack.model.enqueue("prober", { text: reply, chunkSize: 4, chunkDelayMs: 40 });
		const events = client.request("/api/events").then((r) => readSse(r, { maxMs: 90_000 }));
		expect((await client.json("/api/chat", { method: "POST", json: { chatId: chat.body.id, input: { type: "text", text: "Teach me while you drain." } } })).status).toBe(200);
		const turn = client.request(`/api/chats/${chat.body.id}/stream`).then((r) => readSse(r, { maxMs: 90_000 }));
		await new Promise((r) => setTimeout(r, 800));
		const t0 = Date.now();
		await stack.instance(owner).stop(60_000);
		const res = await client.request("/api/chats");
		await res.arrayBuffer();
		expect(res.status).toBe(200);
		expect(servedBy(res)).not.toBe(owner);
		expect(Date.now() - t0, "no TTL wait after a clean drain").toBeLessThan(FLY.leaseTtlMs);

		const [sse, stream] = await Promise.all([events, turn]);
		expect(sse.ended, "the events stream is closed so clients reconnect").toBe(true);
		expect(sse.raw.endsWith(RECONNECT), `events stream tail: ${JSON.stringify(sse.raw.slice(-80))}`).toBe(true);
		expect(stream.ended, "the turn stream is closed").toBe(true);
		// The drain waits for running turns, so this turn completes normally and
		// its stream ends with [DONE] (sent after the Postgres flush). Only a
		// stream the drain cuts off (still open when the drain closes SSE
		// clients) ends with the reconnect event instead; either, never both.
		const tail = JSON.stringify(stream.raw.slice(-120));
		const completed = stream.raw.endsWith("data: [DONE]\n\n") && !stream.raw.includes(RECONNECT);
		const cutOff = stream.raw.endsWith(RECONNECT) && !stream.raw.includes("data: [DONE]");
		expect(completed || cutOff, `turn stream tail: ${tail}`).toBe(true);
		// The drain let the running turn finish and flushed it.
		expect(latestText(stream.frames.filter((f) => f.event !== "reconnect"))).toBe(reply);
		const record = await client.json<{ messages?: Array<{ role: string; content?: unknown }> }>(`/api/chats/${chat.body.id}`);
		expect(JSON.stringify(record.body.messages ?? []), "the finished turn survived the drain").toContain(reply.trim());
	});
});
