import { expect, test } from "@playwright/test";
import { CookieJar, parseSetCookie } from "../lib/http-client.ts";
import { GATES, missing, pendingReason } from "../lib/product-gates.ts";
import { measure, percentile, summarize } from "../lib/stats.ts";

test("percentile is nearest-rank", () => {
	const samples = Array.from({ length: 100 }, (_, i) => i + 1);
	expect(percentile(samples, 95)).toBe(95);
	expect(percentile(samples, 50)).toBe(50);
	expect(percentile(samples, 100)).toBe(100);
	expect(percentile([7], 95)).toBe(7);
	expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
	expect(() => percentile([], 95)).toThrow();
	expect(summarize([3, 1, 2])).toEqual({ n: 3, min: 1, p50: 2, p95: 3, max: 3 });
});

test("measure runs warm-ups unmeasured and keeps a sub-span the callback returns", async () => {
	const calls: number[] = [];
	const out = await measure(3, async (i) => {
		calls.push(i);
		return i >= 0 ? 42 : undefined;
	});
	expect(calls).toEqual([-1, -2, 0, 1, 2]);
	expect(out).toEqual([42, 42, 42]);
});

test("Set-Cookie parsing keeps the flags the auth suite checks", () => {
	const c = parseSetCookie("__Secure-better-auth.session_token=abc.def; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800");
	expect(c.name).toBe("__Secure-better-auth.session_token");
	expect(c.value).toBe("abc.def");
	expect(c.attributes).toMatchObject({ path: "/", httponly: true, secure: true, samesite: "Lax", "max-age": "604800" });
});

test("the cookie jar stores, replaces and expires cookies", () => {
	const jar = new CookieJar();
	const h = (...cookies: string[]) => {
		const headers = new Headers();
		for (const c of cookies) headers.append("set-cookie", c);
		return headers;
	};
	jar.absorb(h("a=1; Path=/", "b=2"));
	expect(jar.header()).toBe("a=1; b=2");
	jar.absorb(h("a=3", "b=; Max-Age=0"));
	expect(jar.header()).toBe("a=3");
	expect(jar.history).toHaveLength(4);
	const copy = jar.clone();
	jar.absorb(h("a=4"));
	expect(copy.get("a")).toBe("3");
});

test("product gates name the stream and what is missing", () => {
	expect(Object.keys(GATES)).toEqual(expect.arrayContaining(["WS0", "WS1", "WS2", "WS3", "WS4", "WS5", "WS6", "WS7", "WS11"]));
	const reason = pendingReason(["WS1"]);
	if (missing("WS1").length) {
		expect(reason).toContain("waits on WS1");
		expect(reason).toContain("src/server/hosted/auth.ts");
	} else expect(reason).toBeUndefined();
});
