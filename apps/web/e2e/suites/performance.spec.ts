/**
 * Performance budgets (PLAN, WS13 table) on the local stack, warm, through
 * the replay router. Each budget runs PERF_N iterations (E2E_PERF_N) after
 * warm-ups and asserts the p95. The numbers go into the test annotations
 * and a JSON attachment, so CI keeps a history.
 *
 * The local stack runs the standalone servers of the e2e build: a
 * production build, with only the test sign-in switched on at build time.
 */
import crypto from "node:crypto";
import { AUTH, BUDGETS, COMPOSER, PAGES, PG_ROLES, SIGN_IN_BUTTON, USER_LOAD_TIMING } from "../contracts.ts";
import { expect, test } from "../fixtures.ts";
import { CHAT_NEW_URL, openSignIn, withTrail } from "../lib/browser.ts";
import type { MockUser } from "../../dev/mock-oidc.ts";
import { connectFakeModel, fakeByokKey } from "../lib/hosted-user.ts";
import { signIn, signInSlot, type ApiClient } from "../lib/http-client.ts";
import { waitsOn } from "../lib/product-gates.ts";
import { latestText, readSse } from "../lib/sse.ts";
import { measure, PERF_N, summarize } from "../lib/stats.ts";

/** Record the numbers (annotation, JSON attachment, stdout) and, when a
 * budget is given, assert the p95. */
function report(name: string, samples: number[], budget?: number) {
	const s = summarize(samples);
	const line = `${name}: p50 ${s.p50.toFixed(1)} ms, p95 ${s.p95.toFixed(1)} ms${budget === undefined ? " (no budget)" : ` (budget ${budget})`}, min ${s.min.toFixed(1)}, max ${s.max.toFixed(1)}, n ${s.n}`;
	console.log(`[perf] ${line}`);
	test.info().annotations.push({ type: "perf", description: line });
	void test.info().attach(`${name}.json`, { body: JSON.stringify({ name, budget: budget ?? null, ...s, samples }, null, 2), contentType: "application/json" });
	if (budget !== undefined) expect(s.p95, `${name} p95 over budget`).toBeLessThan(budget);
}

/** The returning perf user: their key and model slots are set before any
 * measurement, so /chat/new shows the composer, not the onboarding wizard. */
const PERF_USER: MockUser = { sub: "e2e-user-perf", email: "perf@e2e.orbitutor.test", name: "Perf E2E", email_verified: true };
const ONBOARDING = '[data-testid="onboarding-wizard"]';
const WIZARD = (id: string) => `[data-testid="${id}"]`;



test.describe("performance budgets", () => {
	waitsOn(test, "WS2", "WS10");
	test.describe.configure({ mode: "serial" });
	test.setTimeout(600_000);

	let client: ApiClient;
	test.beforeAll(async ({ stack }) => {
		client = (await signIn(stack.url, stack.oidc, PERF_USER)).client;
		await connectFakeModel(client, stack.model.baseUrl, fakeByokKey("perf"));
	});

	test(`sign-in click → /chat/new interactive (returning user): p95 < ${BUDGETS.signInToChatInteractive} ms`, async ({ browser, baseURL, stack }) => {
		const samples = await measure(PERF_N, async () => {
			const context = await browser.newContext({ baseURL });
			const page = await context.newPage();
			try {
				await openSignIn(page);
				stack.oidc.nextUser(PERF_USER);
				await signInSlot(); // below the sign-in rate limit, outside the measured span
				const t0 = performance.now();
				const took = await withTrail(page, "returning sign-in", async () => {
					await page.locator(SIGN_IN_BUTTON).click();
					await page.waitForURL(CHAT_NEW_URL, { timeout: 30_000 });
					await page.locator(COMPOSER).waitFor({ timeout: 30_000 });
					return performance.now() - t0;
				});
				expect(await page.locator(ONBOARDING).count(), "a returning user never sees the onboarding").toBe(0);
				return took;
			} finally {
				await context.close();
			}
		});
		report("sign-in-to-chat", samples, BUDGETS.signInToChatInteractive);
	});

	test("first-time user: sign-in → onboarding → composer (measured, no budget)", async ({ browser, baseURL, stack }) => {
		const toOnboarding: number[] = [];
		const onboardingToComposer: number[] = [];
		const total: number[] = [];
		const n = Math.min(PERF_N, 10);
		for (let i = -1; i < n; i++) {
			const user: MockUser = { sub: `e2e-onb-${crypto.randomBytes(6).toString("hex")}`, email: `onb-${crypto.randomBytes(6).toString("hex")}@e2e.orbitutor.test`, name: "New E2E", email_verified: true };
			const context = await browser.newContext({ baseURL });
			const page = await context.newPage();
			try {
				await openSignIn(page);
				stack.oidc.nextUser(user);
				await signInSlot(); // below the sign-in rate limit, outside the measured span
				const t0 = performance.now();
				const { t1, t2 } = await withTrail(page, "first-time sign-in", async () => {
					await page.locator(SIGN_IN_BUTTON).click();
					await page.waitForURL(CHAT_NEW_URL, { timeout: 30_000 });
					await page.locator(ONBOARDING).waitFor({ timeout: 30_000 });
					const t1 = performance.now();
					// The wizard (slice L7): welcome, model access, model slots,
					// dictation, first lesson. The web app has no phone page.
					await page.locator(WIZARD("onboarding-next")).click();
					await page.locator(WIZARD("add-provider")).click();
					await page.locator(WIZARD("provider-option-openai")).click();
					// A well-formed key that no provider will ever see: the keys
					// API only stores it and the catalog is local (no live ping).
					await page.locator(WIZARD("key-openai-input")).fill(`sk-proj-e2e${crypto.randomBytes(24).toString("hex")}`);
					await page.locator(WIZARD("key-openai-save")).click();
					await page.locator(`${WIZARD("onboarding-next")}:not([disabled])`).click();
					// The model pickers open with OpenAI's recommended models.
					await page.locator(`${WIZARD("setup-save")}:not([disabled])`).click();
					await page.locator(WIZARD("onboarding-page-dictation")).waitFor({ timeout: 30_000 });
					await page.locator(WIZARD("onboarding-skip")).click();
					// With the models set, this page has no content of its own: an empty box is never "visible".
					await page.locator(WIZARD("onboarding-page-lesson")).waitFor({ state: "attached", timeout: 30_000 });
					await page.locator(WIZARD("onboarding-next")).click();
					await page.locator(COMPOSER).waitFor({ timeout: 30_000 });
					const t2 = performance.now();
					return { t1, t2 };
				});
				if (i >= 0) {
					toOnboarding.push(t1 - t0);
					onboardingToComposer.push(t2 - t1);
					total.push(t2 - t0);
				}
			} finally {
				await context.close();
			}
		}
		report("first-time-sign-in-to-onboarding", toOnboarding);
		report("first-time-onboarding-to-composer", onboardingToComposer);
		report("first-time-sign-in-to-composer", total);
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
			// The first turn of a new chat is the prober's. Slow enough that the
			// stream is still running when we attach right after the send.
			stack.model.enqueue("prober", { text: "First token here, then more. ".repeat(10), chunkSize: 4, chunkDelayMs: 20 });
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

		// A real hand-over each time: SIGTERM-drain the owner (it flushes,
		// releases the lease and drops the user from memory), so the other
		// machine claims the lease and loads the user from Postgres on the
		// next request. Expiring the lease row in SQL is not enough: the live
		// owner keeps the user loaded and just renews.
		const samples = await measure(Math.min(PERF_N, 6), async () => {
			const before = await client.request("/api/chats");
			await before.arrayBuffer();
			const owner = stack.instance(before.headers.get("x-e2e-served-by") ?? "");
			await owner.stop(60_000);
			try {
				const t0 = performance.now();
				const res = await client.request("/api/chats");
				const total = performance.now() - t0;
				await res.arrayBuffer();
				expect(res.status).toBe(200);
				expect(res.headers.get("x-e2e-served-by")).not.toBe(owner.id);
				const timing = res.headers.get("server-timing") ?? "";
				const m = new RegExp(`${USER_LOAD_TIMING};dur=([\\d.]+)`).exec(timing);
				expect(m, `the claiming request reports Server-Timing ${USER_LOAD_TIMING} (got "${timing}", request took ${total.toFixed(0)} ms)`).not.toBeNull();
				return Number(m![1]);
			} finally {
				await owner.start();
			}
		}, 1);
		report("user-load-on-claim", samples, BUDGETS.userDataLoadOnClaim);
	});
});
