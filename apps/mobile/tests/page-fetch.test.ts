/**
 * The page reads of the research assistant (D-030): only public HTTPS pages,
 * with each redirect checked before a request.
 */
import { createPageFetch, MAX_ADDRESS, MAX_REDIRECTS } from "@/lib/page-fetch";
import type { NativePageReader, PageReadResult } from "../modules/page-reader/src";

const page = (text = "Tides", contentType = "text/html"): PageReadResult => ({
	status: 200,
	contentType,
	text,
});
const to = (location: string, status = 302): PageReadResult => ({
	status,
	contentType: "",
	location,
	text: "",
});

function reader(answers: Record<string, PageReadResult | Promise<PageReadResult>>) {
	const asked: string[] = [];
	const seconds: number[] = [];
	const cancelled: string[] = [];
	const native: NativePageReader = {
		read: async (_id, host, path, limit) => {
			asked.push(host + path);
			seconds.push(limit);
			const answer = answers[host + path];
			if (!answer) throw new Error(`no answer for ${host + path}`);
			return answer;
		},
		cancel: (id) => void cancelled.push(id),
	};
	return { read: createPageFetch(native), asked, seconds, cancelled };
}

it("runs with the URL parser of the app", () => {
	expect(globalThis.URL).toBe(jest.requireActual("whatwg-url-minimum").URL);
});

it("reads a public page, and gives its last address", async () => {
	const a = reader({
		"example.com/a?q=1": to("/b#top"),
		"example.com/b": to("https://www.example.org/c", 301),
		"www.example.org/c": page(),
	});
	const res = await a.read("https://example.com/a?q=1#part");
	expect(a.asked).toEqual(["example.com/a?q=1", "example.com/b", "www.example.org/c"]);
	expect([res.ok, res.status, res.url]).toEqual([true, 200, "https://www.example.org/c"]);
	expect(res.headers.get("Content-Type")).toBe("text/html");
	expect(await res.text()).toBe("Tides");
});

const REFUSED = [
	"http://example.com/",
	"ftp://example.com/",
	"file:///etc/passwd",
	"https://example.com:8443/",
	"https://user:secret@example.com/",
	"https://user@example.com/",
	"https://192.168.1.1/",
	"https://8.8.8.8/",
	"https://127.1/",
	"https://0x7f.0.0.1/",
	"https://2130706433/",
	"https://[::1]/",
	"https://[2606:4700::1111]/",
	"https://localhost/",
	"https://app.localhost/",
	"https://router/",
	"https://printer.local/",
	"https://PRINTER.LOCAL/",
	"https://printer.local./",
	"https://nas.lan/",
	"https://nas.home.arpa/",
	"https://wiki.internal/",
	"https://%6cocalhost/",
	"https://192%2e168.1.1/",
	"https://192.168.1.%31/",
	"https://router%2elan/",
	"https://example.com%2f.evil.lan/",
	"https://\u{ff11}\u{ff12}\u{ff17}.0.0.1/", // full-width digits
	"https://\u{24db}ocalhost/", // a letter in a circle
	"https://router\u{3002}lan/", // another form of the dot
	"not a url",
];
it.each(REFUSED)("refuses %s with no request", async (url) => {
	const a = reader({});
	await expect(a.read(url)).rejects.toThrow("The phone reads only public https pages.");
	expect(a.asked).toEqual([]);
});

it.each(REFUSED.filter((url) => url.includes("://")))(
	"refuses a redirect to %s before its request",
	async (url) => {
		const a = reader({ "example.com/": to(url) });
		await expect(a.read("https://example.com/")).rejects.toThrow("only public https pages");
		expect(a.asked).toEqual(["example.com/"]);
	},
);

it.each([
	["https://b\u{fc}cher.example.com/", "xn--bcher-kva.example.com"],
	["https://xn--bcher-kva.example.com/", "xn--bcher-kva.example.com"],
	["https://ex%61mple.com/", "example.com"],
])("reads %s only by its plain name", async (url, host) => {
	const a = reader({ [`${host}/`]: page() });
	await a.read(url).catch(() => {});
	for (const asked of a.asked) expect(asked).toBe(`${host}/`);
});

it("asks for no long address, which could carry the words of a lesson", async () => {
	const a = reader({
		"example.com/": to(`/${"b".repeat(3000)}`),
		[`example.com/${"b".repeat(3000)}`]: page(),
		[`example.com/${"a".repeat(MAX_ADDRESS - 1)}`]: page(),
	});
	const long = `https://example.com/${"a".repeat(MAX_ADDRESS)}`;
	await expect(a.read(long)).rejects.toThrow("too long");
	await expect(a.read(`https://example.com/?q=${"a".repeat(MAX_ADDRESS)}`)).rejects.toThrow(
		"too long",
	);
	expect(a.asked).toEqual([]);
	expect((await a.read(`https://example.com/${"a".repeat(MAX_ADDRESS - 1)}`)).ok).toBe(true);
	// The address in a redirect comes from the page, not from the lesson.
	expect((await a.read("https://example.com/")).ok).toBe(true);
});

it("stops after too many redirects", async () => {
	const a = reader({ "example.com/": to("https://example.com/") });
	await expect(a.read("https://example.com/")).rejects.toThrow("too many times");
	expect(a.asked).toHaveLength(MAX_REDIRECTS + 1);
});

it("gives all the steps one time limit", async () => {
	jest.useFakeTimers();
	const slow = new Promise<PageReadResult>((done) => setTimeout(() => done(to("/b")), 20_000));
	const a = reader({ "example.com/a": slow, "example.com/b": page() });
	const read = a.read("https://example.com/a");
	await jest.advanceTimersByTimeAsync(20_000);
	await read;
	expect(a.seconds).toEqual([30, 10]);
	jest.useRealTimers();
});

it.each([
	["not-public", "only public https pages"],
	["too-large", "too large"],
	["timeout", "did not answer in time"],
	["network", "did not answer"],
	["encoding", "cannot read this page"],
] as const)("has a fixed text for %s", async (error, text) => {
	const a = reader({ "example.com/": { error } });
	await expect(a.read("https://example.com/")).rejects.toThrow(text);
});

it("has a fixed text when the native module fails", async () => {
	const a = reader({});
	await expect(a.read("https://example.com/secret")).rejects.toThrow(/^The page did not answer/);
});

it("tells research to leave a PDF", async () => {
	const a = reader({ "example.com/a.pdf": page("", "application/pdf") });
	await expect(a.read("https://example.com/a.pdf")).rejects.toThrow("cannot read PDF files");
});

it("stops the read when the assistant stops", async () => {
	const a = reader({ "example.com/": new Promise(() => {}) });
	const stop = new AbortController();
	const read = a.read("https://example.com/", { signal: stop.signal });
	await Promise.resolve();
	stop.abort();
	await expect(read).rejects.toThrow("stopped");
	expect(a.cancelled).toHaveLength(1);
	await expect(a.read("https://example.com/", { signal: stop.signal })).rejects.toThrow("stopped");
	expect(a.asked).toHaveLength(1);
});
