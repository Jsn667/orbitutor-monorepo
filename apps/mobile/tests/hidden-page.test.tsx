/**
 * The hidden page of the assistants (D-031): one page at a time, with the
 * lesson's own page rules, and an error when it stops or does not answer.
 */
import { act, render, screen } from "@testing-library/react-native";
import { runInNewContext } from "node:vm";

import { HiddenPageHost } from "@/components/hidden-page";
import { allowIslandLoad } from "@/components/web-island";
import { DEMO_CSP, DEMO_LOCK_SCRIPT, FIGURE_CSP } from "@/lib/artifact-html";
import {
	createHiddenPages,
	MAX_DEMO_MESSAGE,
	MAX_FIGURE_MESSAGE,
	PAGE_WAIT_MS,
} from "@/lib/hidden-pages";

import { resetWebviews, sendFromPage, webviews } from "./helpers/fake-webview";

const CLEAN = { consoleErrors: [], pageErrors: [], failedRequests: [] };
const report = (value: object) => JSON.stringify({ type: "demo-test", ...CLEAN, ...value });
const shown = () => webviews()[0]!;
const html = () => (shown().props.source as { html: string }).html;
const answer = (raw: string) => act(async () => sendFromPage(shown(), raw));

beforeEach(resetWebviews);
const made: ReturnType<typeof createHiddenPages>[] = [];
afterEach(async () => {
	await act(async () => {
		// A limit, because a page that does not end must fail the test and not hold it.
		for (const pages of made.splice(0))
			for (let left = 5; left > 0 && pages.current(); left--) pages.stopped(pages.current()!.id);
	});
	jest.useRealTimers();
});

async function host() {
	const pages = createHiddenPages(() => true);
	made.push(pages);
	await render(<HiddenPageHost pages={pages} />);
	return pages;
}
/** Starts a run and lets the host show it. */
async function start<T>(run: () => Promise<T>) {
	let result!: Promise<T>;
	await act(async () => {
		result = run();
		result.catch(() => {});
	});
	return { result };
}

it("tests a demo with the page rules of the lesson", async () => {
	const pages = await host();
	expect(webviews()).toHaveLength(0);
	const { result } = await start(() => pages.runDemo("<p>x</p>", { probe: "1 + 1" }));
	const page = html();
	expect(page).toContain(DEMO_CSP);
	expect(page).toContain('<iframe sandbox="allow-scripts" srcdoc="');
	expect(page).toContain(DEMO_LOCK_SCRIPT.slice(0, 40));
	const { props } = shown();
	expect(props).toMatchObject({ incognito: true, mediaCapturePermissionGrantType: "deny" });
	expect(allowIslandLoad("https://example.com/")).toBe(false);
	await answer(report({ probeResult: "2" }));
	expect(await result).toEqual({ ...CLEAN, probeResult: "2", ok: true });
	expect(screen.queryByTestId("hidden-page")).toBeNull();
});

const allow = (url: string, isTopFrame = false) =>
	(shown().props.onShouldStartLoadWithRequest as (r: object) => boolean)({ url, isTopFrame });

it("gives each frame of a demo the lock, and lets the page load one frame", async () => {
	const pages = await host();
	await start(() => pages.runDemo("<p>x</p>"));
	const { props } = shown();
	expect(props.injectedJavaScriptBeforeContentLoadedForMainFrameOnly).toBe(false);
	const window: Record<string, unknown> = { RTCPeerConnection: class {}, WebTransport: class {} };
	runInNewContext(props.injectedJavaScriptBeforeContentLoaded as string, { window });
	for (const name of [
		"RTCPeerConnection",
		"webkitRTCPeerConnection",
		"RTCDataChannel",
		"WebTransport",
	])
		expect(Object.getOwnPropertyDescriptor(window, name)).toMatchObject({
			value: undefined,
			writable: false,
			configurable: false,
		});
	expect(allow("about:blank", true)).toBe(true);
	expect(allow("https://cdn.jsdelivr.net/")).toBe(false);
	expect(allow("about:srcdoc")).toBe(true);
	expect(allow("about:srcdoc")).toBe(false);
	// The page loads one more time after its process stops: the new page has its own frame.
	await act(async () => (props.onContentProcessDidTerminate as () => void)());
	expect(allow("about:srcdoc")).toBe(true);
	expect(allow("about:srcdoc")).toBe(false);
});

it("lets a figure load no frame", async () => {
	const pages = await host();
	await start(() => pages.renderSvg("<svg/>"));
	expect(shown().props.injectedJavaScriptBeforeContentLoadedForMainFrameOnly).toBe(true);
	expect(allow("about:srcdoc")).toBe(false);
});

it("counts no time in the background", async () => {
	jest.useFakeTimers();
	const pages = await host();
	const one = await start(() => pages.renderSvg("<svg/>"));
	const done = jest.fn();
	void one.result.then(done, done);
	await act(async () => pages.pause());
	const two = await start(() => pages.renderSvg("<svg/>"));
	void two.result.then(done, done);
	await act(() => jest.advanceTimersByTimeAsync(PAGE_WAIT_MS * 3));
	expect(done).not.toHaveBeenCalled();
	await answer(JSON.stringify({ type: "figure-png", data: "AAAA" }));
	expect(await one.result).toBe("AAAA");
	await act(() => jest.advanceTimersByTimeAsync(PAGE_WAIT_MS * 3));
	expect(done).toHaveBeenCalledTimes(1);
	await act(async () => pages.resume());
	await act(() => jest.advanceTimersByTimeAsync(PAGE_WAIT_MS - 1));
	expect(done).toHaveBeenCalledTimes(1);
	await act(() => jest.advanceTimersByTimeAsync(1));
	await expect(two.result).rejects.toThrow("did not answer");
});

it("cannot be seen, touched or read", async () => {
	const pages = await host();
	await start(() => pages.renderSvg("<svg/>"));
	const view = screen.getByTestId("hidden-page", { includeHiddenElements: true });
	expect(view.props).toMatchObject({
		pointerEvents: "none",
		accessibilityElementsHidden: true,
	});
	expect(screen.queryByTestId("hidden-page")).toBeNull();
});

it("gives the errors of a demo", async () => {
	const pages = await host();
	const { result } = await start(() => pages.runDemo("<p>x</p>"));
	await answer(report({ pageErrors: ["x is not defined"], consoleErrors: ["bad"] }));
	expect(await result).toMatchObject({
		ok: false,
		pageErrors: ["x is not defined"],
		consoleErrors: ["bad"],
	});
});

it("fails a demo that needs a file that the phone blocks", async () => {
	const pages = await host();
	const demo = '<script src="https://evil.example/x.js"></script>';
	const { result } = await start(() => pages.runDemo(demo));
	await answer(report({}));
	const { ok, failedRequests } = await result;
	expect(ok).toBe(false);
	expect(failedRequests.join()).toContain("evil.example");
	expect(failedRequests.join()).toContain("cdn.jsdelivr.net");
});

it("draws a figure as a picture, with no script and no network", async () => {
	const pages = await host();
	const { result } = await start(() =>
		pages.renderSvg('<svg width="10"><script>x()</script></svg>'),
	);
	expect(html()).toContain(FIGURE_CSP);
	expect(html()).not.toContain("<script");
	await answer(JSON.stringify({ type: "figure-png", data: "iVBORw0KGgo=" }));
	expect(await result).toBe("iVBORw0KGgo=");
});

it("gives an error for a figure that cannot be drawn", async () => {
	const pages = await host();
	const { result } = await start(() => pages.renderSvg("<svg"));
	await answer(JSON.stringify({ type: "figure-error" }));
	await expect(result).rejects.toThrow("cannot be drawn");
});

it("runs one page at a time, in order", async () => {
	const pages = await host();
	const one = await start(() => pages.renderSvg("<svg/>"));
	const two = await start(() => pages.runDemo("<p>two</p>"));
	expect(webviews()).toHaveLength(1);
	await answer(JSON.stringify({ type: "figure-png", data: "AAAA" }));
	expect(await one.result).toBe("AAAA");
	expect(webviews()).toHaveLength(1);
	await answer(report({}));
	expect((await two.result).ok).toBe(true);
});

it("fails when the page does not answer, and then runs the next one", async () => {
	jest.useFakeTimers();
	const pages = await host();
	const { result } = await start(() => pages.runDemo("<script>for(;;);</script>"));
	const next = await start(() => pages.renderSvg("<svg/>"));
	const refused = expect(result).rejects.toThrow("did not answer");
	await act(() => jest.advanceTimersByTimeAsync(PAGE_WAIT_MS));
	await refused;
	expect(webviews()).toHaveLength(1);
	await answer(JSON.stringify({ type: "figure-png", data: "AAAA" }));
	expect(await next.result).toBe("AAAA");
});

it("fails when the page stops", async () => {
	const pages = await host();
	const { result } = await start(() => pages.runDemo("<p>x</p>"));
	const stop = () => act(async () => (shown().props.onContentProcessDidTerminate as () => void)());
	await stop(); // the island loads the page one more time
	await stop();
	await expect(result).rejects.toThrow("stopped");
});

it("fails when no hidden page is on the screen", async () => {
	jest.useFakeTimers();
	const { result } = await start(() => createHiddenPages(() => true).runDemo("<p>x</p>"));
	const refused = expect(result).rejects.toThrow("did not answer");
	await act(() => jest.advanceTimersByTimeAsync(PAGE_WAIT_MS));
	await refused;
});

it.each([
	"not json",
	'{"type":"demo-test"}',
	'{"type":"demo-test","consoleErrors":"x","pageErrors":[],"failedRequests":[]}',
	'{"type":"figure-png","data":"<script>"}',
	'{"type":"figure-png","data":""}',
])("does not trust a message that is not ours: %s", async (raw) => {
	const pages = await host();
	const { result } = await start(() => pages.runDemo("<p>x</p>"));
	const done = jest.fn();
	void result.then(done, done);
	await answer(raw);
	expect(done).not.toHaveBeenCalled();
});

it("runs no demo when the phone cannot limit the network of a page", async () => {
	const pages = createHiddenPages(() => false);
	await expect(pages.runDemo("<p>x</p>")).rejects.toThrow("cannot test a demo");
	expect(pages.current()).toBeNull();
	void pages.renderSvg("<svg/>").catch(() => {});
	expect(pages.current()).not.toBeNull(); // a figure has no script
	pages.stopped(pages.current()!.id);
});

it.each([
	["a demo", MAX_DEMO_MESSAGE, "runDemo", report({})],
	["a figure", MAX_FIGURE_MESSAGE, "renderSvg", '{"type":"figure-png","data":"AAAA"}'],
] as const)("refuses a message of %s that is too long", async (_, limit, run, ok) => {
	const pages = await host();
	const one = await start<unknown>(() => pages[run]("<svg/>"));
	const refused = expect(one.result).rejects.toThrow("too much data");
	await answer(ok.padEnd(limit + 1));
	await refused;
	const two = await start<unknown>(() => pages[run]("<svg/>"));
	await answer(ok.padEnd(limit));
	expect(await two.result).toBeTruthy();
});

it("takes the answer of a probe only as a text, and cuts it", async () => {
	const pages = await host();
	const object = await start(() => pages.runDemo("<p>x</p>", { probe: "1" }));
	await answer(report({ probeResult: { a: [1] } }));
	expect(await object.result).not.toHaveProperty("probeResult");
	const long = await start(() => pages.runDemo("<p>x</p>", { probe: "1" }));
	await answer(report({ probeResult: "x".repeat(9000) }));
	expect((await long.result).probeResult).toBe("x".repeat(2000));
});

it("cuts long error texts of a page", async () => {
	const pages = await host();
	const { result } = await start(() => pages.runDemo("<p>x</p>"));
	const many = Array.from({ length: 50 }, (_, i) => `${i}`.repeat(1000));
	await answer(report({ pageErrors: many }));
	const { pageErrors } = await result;
	expect(pageErrors).toHaveLength(20);
	expect(Math.max(...pageErrors.map((e) => e.length))).toBeLessThanOrEqual(500);
});

it("the test script keeps the demo's text inside its own string", async () => {
	const pages = await host();
	await start(() => pages.runDemo("<p>x</p>", { probe: '"</script><img src=x>"' }));
	const inner = /srcdoc="([^"]*)"/
		.exec(html())![1]!
		.replace(/&quot;/g, '"')
		.replace(/&lt;/g, "<")
		.replace(/&amp;/g, "&");
	const scripts = [...inner.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
	expect(scripts).toHaveLength(2);
	expect(() => runInNewContext(`(function(){${scripts[1]}})`)).not.toThrow();
});
