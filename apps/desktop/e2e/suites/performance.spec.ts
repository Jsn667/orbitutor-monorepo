/**
 * Performance budgets (PLAN, WS13 table) on the local stack, warm, through
 * the replay router. Each budget runs PERF_N iterations (E2E_PERF_N) after
 * warm-ups and asserts the p95. The numbers go into the test annotations
 * and a JSON attachment, so CI keeps a history.
 *
 * Note: the local stack runs `next dev` (the mock IdP needs a non-production
 * server), which is slower than the production server. Run these against a
 * production build before treating a miss as a product regression.
 */
import { AUTH, BUDGETS, COMPOSER, PAGES, PG_ROLES, SIGN_IN_BUTTON, USER_LOAD_TIMING } from "../contracts.ts";
import { expect, test, USER_A } from "../fixtures.ts";
import { connectFakeModel, fakeByokKey } from "../lib/hosted-user.ts";
import { signIn, type ApiClient } from "../lib/http-client.ts";
import { waitsOn } from "../lib/product-gates.ts";
import { latestText, readSse } from "../lib/sse.ts";
import { measure, PERF_N, summarize } from "../lib/stats.ts";

function report(name: string, samples: number[], budget: number) {
	const s = summarize(samples);
	test.info().annotations.push({ type: "perf", description: `${name}: p95 ${s.p95.toFixed(1)} ms (budget ${budget}), p50 ${s.p50.toFixed(1)}, n ${s.n}` });
	void test.info().attach(`${name}.json`, { body: JSON.stringify({ name, budget, ...s, samples }, null, 2), contentType: "application/json" });
	expect(s.p95, `${name} p95 over budget`).toBeLessThan(budget);
}

test.describe("performance budgets", () => {
	waitsOn(test, "WS2", "WS10");
	test.describe.configure({ mode: "serial" });
	test.setTimeout(600_000);

	let client: ApiClient;
	test.beforeAll(async ({ stack }) => {
		client = (await signIn(stack.url, stack.oidc, USER_A)).client;
		await connectFakeModel(client, stack.model.baseUrl, fakeByokKey("perf"));
	});

	test(`sign-in click → /chat/new interactive: p95 < ${BUDGETS.signInToChatInteractive} ms`, async ({ browser, baseURL }) => {
		const samples = await measure(PERF_N, async () => {
			const context = await browser.newContext({ baseURL });
			const page = await context.newPage();
			try {
				await page.goto(PAGES.signIn);
				const button = page.locator(SIGN_IN_BUTTON);
				await button.waitFor();
				const t0 = performance.now();
				await button.click();
				await page.waitForURL(new RegExp(`${PAGES.chatNew}$`));
				await page.locator(COMPOSER).waitFor();
				return performance.now() - t0;
			} finally {
				await context.close();
			}
		});
		report("sign-in-to-chat", samples, BUDGETS.signInToChatInteractive);
	});

	test(`/chat/new TTFB, returning user: p95 < ${BUDGETS.chatNewTtfb} ms`, async () => {
		const samples = await measure(PERF_N, async () => {
			const t0 = performance.now();
			const res = await client.request(PAGES.chatNew); // resolves at the response headers
			const ttfb = performance.now() - t0;
			expect(res.status).toBe(200);
			await res.arrayBuffer();
			return ttfb;
		});
		report("chat-new-ttfb", samples, BUDGETS.chatNewTtfb);
	});

	test(`authenticated API: p95 < ${BUDGETS.authedApi} ms`, async () => {
		const routes = ["/api/chats", "/api/settings", "/api/keys", "/api/graph", "/api/themes", AUTH.getSession];
		const samples = await measure(PERF_N * routes.length, async (i) => {
			const res = await client.request(routes[Math.abs(i) % routes.length]!);
			await res.arrayBuffer();
			expect(res.status).toBe(200);
		}, routes.length * 2);
		report("authed-api", samples, BUDGETS.authedApi);
	});

	test(`first streamed token after send (fake model): p95 < ${BUDGETS.firstToken} ms`, async ({ stack }) => {
		const samples = await measure(PERF_N, async () => {
			const chat = await client.json<{ id: string }>("/api/chats", { method: "POST", json: { title: "perf" } });
			stack.model.enqueue("prober", { text: "First token here, then more.", chunkSize: 4 });
			const t0 = performance.now();
			const post = await client.json("/api/chat", { method: "POST", json: { chatId: chat.body.id, input: { type: "text", text: "hello" } } });
			expect(post.status).toBe(200);
			// Attach after the send: an idle stream answers "settled" at once.
			const read = await readSse(await client.request(`/api/chats/${chat.body.id}/stream`), { startedAt: t0, first: (f) => latestText([f]).length > 0, until: (f) => latestText(f).length > 0, maxMs: 10_000 });
			expect(read.firstMatchMs, "a text token arrived").toBeDefined();
			return read.firstMatchMs!;
		});
		report("first-token", samples, BUDGETS.firstToken);
	});

	test(`user data load on lease claim (1 MB user): p95 < ${BUDGETS.userDataLoadOnClaim} ms`, async ({ stack }) => {
		// Grow the user to about 1 MB of chats.
		const filler = "x".repeat(200);
		for (let i = 0; i < 4_000; i++) await client.json("/api/chats", { method: "POST", json: { title: `${i} ${filler}`.slice(0, 250) } });
		const userId = (await client.json<{ user: { id: string } }>(AUTH.getSession)).body.user.id;
		const size = Number(await stack.pg.sql(`SELECT coalesce(sum(pg_column_size(c.*)), 0) FROM chats c WHERE user_id = '${userId}'`, PG_ROLES.database));
		expect(size).toBeGreaterThanOrEqual(1_000_000);

		const samples = await measure(Math.min(PERF_N, 10), async () => {
			// Release the lease the way a drain does, so the next request claims and loads.
			await stack.pg.sql(`UPDATE user_leases SET expires_at = now() WHERE user_id = '${userId}'`, PG_ROLES.database);
			await new Promise((r) => setTimeout(r, 5_500)); // past the ~5 s ownership cache
			const t0 = performance.now();
			const res = await client.request("/api/chats");
			const total = performance.now() - t0;
			await res.arrayBuffer();
			expect(res.status).toBe(200);
			const timing = res.headers.get("server-timing") ?? "";
			const m = new RegExp(`${USER_LOAD_TIMING};dur=([\\d.]+)`).exec(timing);
			return m ? Number(m[1]) : total;
		}, 1);
		report("user-load-on-claim", samples, BUDGETS.userDataLoadOnClaim);
	});
});
