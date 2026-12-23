/**
 * Browser-side helpers for the hosted suites: sign in through the real
 * sign-in page and the mock IdP (so the browser's own cookie jar receives
 * the `__Secure-` session cookie from the server, exactly as in
 * production), and read cookies back.
 *
 * `waitHydrated` waits until React has attached its props to an element
 * (for client controls that do nothing before hydration).
 */
import type { BrowserContext, Cookie, Page } from "@playwright/test";
import { PAGES, SESSION_COOKIE, SIGN_IN_BUTTON } from "../contracts.ts";
import type { MockOidc, MockUser } from "../../dev/mock-oidc.ts";
import { signInSlot } from "./http-client.ts";

export const CHAT_NEW_URL = new RegExp(`${PAGES.chatNew.replace(/\//g, "\\/")}$`);
export const SIGN_IN_URL = new RegExp(`${PAGES.signIn}(\\?|$)`);

/** Wait until React has hydrated the element `selector` matches. */
export async function waitHydrated(page: Page, selector: string, timeout = 60_000) {
	await page.waitForFunction(
		(sel) => {
			const el = document.querySelector(sel);
			return !!el && Object.keys(el).some((k) => k.startsWith("__reactProps$"));
		},
		selector,
		{ timeout },
	);
}

/** Open /sign-in. Its provider buttons are plain HTML forms (they work
 * before hydration), so a visible button is a clickable one. */
export async function openSignIn(page: Page) {
	await page.goto(PAGES.signIn);
	await page.locator(SIGN_IN_BUTTON).waitFor();
}

/** Run `body`; if it throws, rethrow with the documents and auth calls the
 * page made (status, URL, the machine that served it) and console errors. */
export async function withTrail<T>(page: Page, label: string, body: () => Promise<T>): Promise<T> {
	const trail: string[] = [];
	const onResponse = (r: import("@playwright/test").Response) => {
		if (r.request().resourceType() === "document" || r.url().includes("/api/auth/") || r.status() >= 400) trail.push(`${r.status()} ${r.request().method()} ${r.url()} [${r.headers()["x-e2e-served-by"] ?? "-"}]`);
	};
	const onConsole = (m: import("@playwright/test").ConsoleMessage) => {
		if (m.type() === "error" || /reload|Fast Refresh/i.test(m.text())) trail.push(`console.${m.type()}: ${m.text().slice(0, 160)}`);
	};
	page.on("response", onResponse);
	page.on("console", onConsole);
	try {
		return await body();
	} catch (err) {
		const seen = await page.evaluate(() => JSON.stringify({ url: location.pathname, ids: [...document.querySelectorAll("[data-testid]")].filter((e) => (e as HTMLElement).offsetParent !== null).map((e) => (e as HTMLElement).dataset.testid).slice(0, 60), text: document.body.innerText.slice(0, 1500) })).catch(String);
		console.log(`[seen] ${(err as Error).message.slice(0, 400)}\n[seen] ${seen}`);
		throw new Error(`${label}: ${(err as Error).message.split("\n")[0]}\n${trail.slice(-40).join("\n")}`);
	} finally {
		page.off("response", onResponse);
		page.off("console", onConsole);
	}
}

/** Sign `user` in through the sign-in page; resolves on /chat/new. */
export async function browserSignIn(page: Page, oidc: MockOidc, user: MockUser) {
	await withTrail(page, "browser sign-in failed", async () => {
		await openSignIn(page);
		oidc.nextUser(user);
		await signInSlot();
		await page.locator(SIGN_IN_BUTTON).click();
		await page.waitForURL(CHAT_NEW_URL, { timeout: 60_000 });
	});
}

export async function sessionCookie(context: BrowserContext): Promise<Cookie | undefined> {
	return (await context.cookies()).find((c) => c.name === SESSION_COOKIE);
}

/** A same-origin fetch from inside the page (the browser's cookies, and the
 * Origin header a real client sends). */
export async function pageFetch(page: Page, path: string, init: { method?: string; json?: unknown } = {}): Promise<{ status: number; text: string }> {
	return page.evaluate(
		async ({ path, init }) => {
			const res = await fetch(path, {
				method: init.method ?? (init.json === undefined ? "GET" : "POST"),
				headers: init.json === undefined ? undefined : { "content-type": "application/json" },
				body: init.json === undefined ? undefined : JSON.stringify(init.json),
			});
			return { status: res.status, text: await res.text() };
		},
		{ path, init },
	);
}
