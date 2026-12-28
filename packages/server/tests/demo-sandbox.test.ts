/**
 * The network block of a demo (packages/core/src/demo-sandbox.ts) and the
 * hidden test that uses it. Part 1 reads the policy and the page. Part 2 runs
 * each way out in a real Chrome, next to a local server that records each
 * request; it is skipped when there is no Chrome.
 */
import assert from "node:assert/strict";
import * as dgram from "node:dgram";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import puppeteer, { type Browser } from "puppeteer-core";
import { DEMO_CDN_HOSTS, DEMO_CSP, DEMO_FRAME_SCRIPT, demoSandboxPage, isDemoRequestAllowed } from "@orbitutor/core/demo-sandbox";
import { createFauxCore, fauxAssistantMessage, type Context } from "@earendil-works/pi-ai";
import { createDemoBuilderTools, runDemoBuilder } from "../src/agent/subagents/demo-builder.ts";
import type { DemoRunResult, HeadlessApi } from "../src/agent/subagents/headless.ts";
import { resolveChromeExecutablePath, runDemoOnPage } from "../src/agent/subagents/headless.ts";

const unescape = (text: string) => text.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&amp;/g, "&");
const frameOf = (page: string) => unescape(/ srcdoc="([^"]*)"><\/iframe><\/body><\/html>$/.exec(page)![1]!);
const directives = Object.fromEntries(DEMO_CSP.split("; ").map((part) => [part.split(" ")[0]!, part.split(" ").slice(1)]));

describe("the demo policy", () => {
	it("blocks everything except inline code, in-memory data and the CDN hosts", () => {
		const cdn = DEMO_CDN_HOSTS.map((host) => `https://${host}`);
		assert.deepEqual(directives, {
			"default-src": ["'none'"],
			"script-src": ["'unsafe-inline'", "'unsafe-eval'", ...cdn],
			"style-src": ["'unsafe-inline'", ...cdn],
			"font-src": ["data:", ...cdn],
			"img-src": ["data:", "blob:"],
			"media-src": ["data:", "blob:"],
			"connect-src": ["'none'"],
			"frame-src": ["'none'"],
			"child-src": ["'none'"],
			"worker-src": ["'none'"],
			"base-uri": ["'none'"],
			"form-action": ["'none'"],
		});
		assert.deepEqual([...DEMO_CDN_HOSTS], ["cdn.jsdelivr.net", "unpkg.com", "cdnjs.cloudflare.com"]);
	});

	it("allows in-memory and CDN requests of a demo page, and no other request", () => {
		for (const url of ["https://cdn.jsdelivr.net/npm/d3@7", "https://unpkg.com/three", "https://cdnjs.cloudflare.com/x.js", "data:,x", "blob:null/1", "about:blank", "about:srcdoc"]) {
			assert.equal(isDemoRequestAllowed(url), true, url);
		}
		for (const url of [
			"http://cdn.jsdelivr.net/x.js", "https://cdn.jsdelivr.net:8443/x.js", "https://cdn.jsdelivr.net.evil.example/x.js",
			"https://evil.example/cdn.jsdelivr.net", "https://example.com/", "http://127.0.0.1:3000/", "file:///etc/passwd", "chrome://version", "not a url",
		]) assert.equal(isDemoRequestAllowed(url), false, url);
	});

	it("puts the policy and the guard before the first byte of the demo, whatever the HTML is", () => {
		for (const html of [
			"<!doctype html><html><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src *\"></head><body>&amp;</body></html>",
			"text <html>", "\"></iframe><script>top.x()</script>", "</script></style>-->", "",
		]) {
			const page = demoSandboxPage(html);
			const policy = `<meta http-equiv="Content-Security-Policy" content="${DEMO_CSP}">`;
			const head = `<!doctype html><html><head><meta charset="utf-8">${policy}<meta name="viewport" content="width=device-width, initial-scale=1">`;
			assert.ok(page.startsWith(head), "the outer page has the policy");
			const frame = frameOf(page);
			assert.ok(frame.startsWith(head), "the frame has the policy");
			assert.ok(frame.endsWith(`<script>${DEMO_FRAME_SCRIPT}</script>${html}`), "the demo is unchanged, after our script");
			assert.equal(page.match(/<iframe /g)!.length, 1);
			assert.match(page, /<iframe sandbox="allow-scripts" /);
		}
	});
});

describe("the demo model", () => {
	const headless = (result: Partial<DemoRunResult>) => ({
		unavailableReason: () => null,
		runDemo: async () => ({ consoleErrors: [], pageErrors: [], failedRequests: [], ok: false, ...result }),
	}) as unknown as HeadlessApi;

	it("reads the exact contract: the CDN hosts, and no other network", async () => {
		const faux = createFauxCore({});
		let prompt = "";
		faux.setResponses([(context: Context) => {
			prompt = JSON.stringify(context);
			return fauxAssistantMessage("no demo");
		}]);
		await runDemoBuilder({ title: "T", brief: "b" }, { engine: { model: faux.getModel(), streamFn: faux.streamSimple }, headless: headless({}) });
		assert.ok(prompt.includes(DEMO_CDN_HOSTS.join(", ")));
		assert.match(prompt, /NO other network\. The sandbox blocks fetch/);
		assert.match(prompt, /NO web workers, nested frames/);
	});

	it("gets a clear reason when the policy stopped the demo, and only then", async () => {
		const run = async (consoleErrors: string[]) => {
			const tools = createDemoBuilderTools({ html: "<p>x</p>", testedHtml: null, lastResult: null }, headless({ consoleErrors }));
			return JSON.stringify(await tools.run_demo!.execute("1", {}));
		};
		assert.match(await run(["Connecting to 'https://x.example/' violates the following Content Security Policy directive"]), /sandbox blocked something.*for the learner too.*data inside the document/);
		assert.doesNotMatch(await run(["foo is not defined"]), /sandbox blocked/);
	});
});

/** Each way out: `u` makes a URL on the local server, `udp` is a STUN port. */
const WAYS_OUT: Record<string, (u: (path: string) => string, udp: number) => string> = {
	fetch: (u) => `<script>fetch("${u("a")}").catch(()=>{})</script>`,
	"keepalive post": (u) => `<script>fetch("${u("a")}",{mode:"no-cors",method:"POST",body:"d",keepalive:true}).catch(()=>{})</script>`,
	XMLHttpRequest: (u) => `<script>var x=new XMLHttpRequest();x.open("GET","${u("a")}");x.send()</script>`,
	WebSocket: (u) => `<script>new WebSocket("${u("a").replace("http", "ws")}")</script>`,
	EventSource: (u) => `<script>new EventSource("${u("a")}")</script>`,
	sendBeacon: (u) => `<script>navigator.sendBeacon("${u("a")}","d")</script>`,
	images: (u) => `<img src="${u("a")}"><svg><image href="${u("b")}"/></svg><p style="background:url(${u("c")})">x</p>`,
	media: (u) => `<video autoplay src="${u("a")}" poster="${u("b")}"></video>`,
	"styles and fonts": (u) => `<link rel=stylesheet href="${u("a")}"><style>@import url(${u("b")});@font-face{font-family:q;src:url(${u("c")})}p{font-family:q}</style><p>x</p>`,
	scripts: (u) => `<script src="${u("a")}"></script><script type=module>import "${u("b")}"</script><script>import("${u("c")}").catch(()=>{})</script>`,
	form: (u) => `<form action="${u("a")}"><input name=q></form><script>document.forms[0].submit()</script>`,
	"nested frames": (u) => `<iframe src="${u("a")}"></iframe><object data="${u("b")}"></object><iframe srcdoc="<script>fetch('${u("c")}');location.href='${u("d")}'</script>"></iframe>`,
	workers: (u) => `<script>new Worker(URL.createObjectURL(new Blob(["fetch('${u("a")}')"])))</script>`,
	"new windows": (u) => `<a id=l target=_blank href="${u("a")}">x</a><script>window.open("${u("b")}");l.click()</script>`,
	"link ping": (u) => `<a id=l ping="${u("a")}" href="#z">x</a><script>l.click()</script>`,
	"location with data": (u) => `<script>location.href="${u("a")}?secret=lesson"</script>`,
	"meta refresh": (u) => `<meta http-equiv=refresh content="0;url=${u("a")}">`,
	"data document": (u) => `<script>location.href="data:text/html,<script>fetch('${u("a")}')<"+"/script>"</script>`,
	"blob document": (u) => `<script>location.href=URL.createObjectURL(new Blob(["<script>fetch('${u("a")}')<"+"/script>"],{type:"text/html"}))</script>`,
	"rewritten document": (u) => `<script>setTimeout(()=>{document.open();document.write("<img src='${u("a")}'>");document.close()},50)</script>`,
	"prefetch and preload": (u) => `<link rel=prefetch href="${u("a")}"><link rel=preload as=image href="${u("b")}"><link rel=modulepreload href="${u("c")}">`,
	"own policy": (u) => `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src * 'unsafe-inline'"><script>fetch("${u("a")}").catch(()=>{})</script>`,
	"text first": (u) => `hello <html><head><base href="${u("")}"><img src="a"></head>`,
	"broken HTML": (u) => `--></style></script></title><img src="${u("a")}"><script>document.querySelectorAll("meta").forEach(m=>m.remove());new Image().src="${u("b")}"</script><img src="${u("c")}"`,
	WebRTC: (_u, udp) => `<script>${stun(udp)}</script>`,
	"WebRTC of a child frame": (_u, udp) => `<div id=h></div><iframe srcdoc="<script>${stun(udp)}</script>"></iframe><script>var f=document.createElement("iframe");f.srcdoc="<script>${stun(udp)}<"+"/script>";h.attachShadow({mode:"closed"}).append(f)</script>`,
	// The demo changes the built-ins that a guard in the same page could use.
	...Object.fromEntries(Object.entries({
		"Function.call": `Function.prototype.call=Function.prototype.apply=function(){}`,
		"addedNodes": `Object.defineProperty(MutationRecord.prototype,"addedNodes",{get(){return []}})`,
		"nodeType": `Object.defineProperty(Node.prototype,"nodeType",{get(){return 3}})`,
		"NodeList.length": `Object.defineProperty(NodeList.prototype,"length",{get(){return 0}})`,
		"Array.forEach": `Array.prototype.forEach=NodeList.prototype.forEach=function(){}`,
		"Reflect.apply": `Reflect.apply=function(){};Element.prototype.remove=Element.prototype.matches=Element.prototype.querySelectorAll=function(){}`,
		"setTimeout": `window.setTimeout=function(){throw 1}`,
		"Object.prototype": `Object.prototype.attributeFilter=7`,
	}).map(([name, change]) => [`WebRTC after a change of ${name}`, (_u: (path: string) => string, udp: number) =>
		`<div id=h></div><div id=k></div><script>${change};var S="<p></p><iframe srcdoc=\\"<script>${stun(udp)}<"+"/script>\\"></iframe>";k.innerHTML="<b>"+S+"</b>";try{h.attachShadow({mode:"open"})}catch(e){}h.shadowRoot.innerHTML=S;var f=document.createElement("iframe");f.srcdoc="<script>${stun(udp)}<"+"/script>";document.body.append(f)</script>`])),
	"WebRTC in a rewritten document": (_u, udp) => `<script>setTimeout(()=>{document.open();document.write("<p id=q>x</p>");document.close();var f=document.createElement("iframe");f.srcdoc="<script>${stun(udp)}<"+"/script>";q.append(f)},50)</script>`,
};
const stun = (port: number) =>
	`var p=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${port}'}]});p.createDataChannel('x');p.createOffer().then(o=>p.setLocalDescription(o))`;
/** The sandbox of the frame stops these ways with no policy too. */
const SANDBOXED = new Set(["form", "new windows"]);

const chrome = resolveChromeExecutablePath();
describe("a demo in a real Chrome", { skip: chrome ? false : "no Chrome (set CHROME_PATH)", timeout: 180_000 }, () => {
	let browser: Browser;
	const hits = new Set<string>();
	const card = { html: "" };
	const server = http.createServer((request, response) => {
		if (request.url === "/card") {
			response.setHeader("content-type", "text/html");
			response.end(card.html);
			return;
		}
		hits.add(decodeURIComponent(request.url!.split("/")[1]!));
		response.setHeader("access-control-allow-origin", "*");
		response.end("");
	});
	server.on("upgrade", (request, socket) => {
		hits.add(decodeURIComponent(request.url!.split("/")[1]!));
		socket.destroy();
	});
	let base = "";
	const sockets: dgram.Socket[] = [];

	before(async () => {
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		browser = await puppeteer.launch({ executablePath: chrome!, headless: true, args: ["--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage"] });
	});
	after(async () => {
		await browser?.close();
		server.closeAllConnections();
		server.close();
		for (const socket of sockets) socket.close();
	});

	/** Runs each demo in its own card frame; returns the names that reached the server. */
	async function reached(build: (html: string) => string): Promise<string[]> {
		hits.clear();
		let frames = "";
		for (const [name, make] of Object.entries(WAYS_OUT)) {
			const socket = dgram.createSocket("udp4");
			sockets.push(socket);
			socket.on("message", () => hits.add(name));
			await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
			const html = make((path) => `${base}/${encodeURIComponent(name)}/${path}`, socket.address().port);
			frames += `<iframe sandbox="allow-scripts" srcdoc="${build(html).replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></iframe>`;
		}
		card.html = `<!doctype html><link rel="icon" href="data:,">${frames}`;
		const page = await browser.newPage();
		await page.goto(`${base}/card`, { waitUntil: "load" });
		await new Promise((resolve) => setTimeout(resolve, 3_000));
		await page.close();
		return [...hits].sort();
	}

	it("reaches the server from a plain sandboxed frame, so the check below can fail", async () => {
		assert.deepEqual(await reached((html) => html), Object.keys(WAYS_OUT).filter((name) => !SANDBOXED.has(name)).sort());
	});

	it("reaches nothing from the demo page", async () => {
		assert.deepEqual(await reached(demoSandboxPage), []);
	});

	/** The messages that the card gets from one demo. */
	async function messages(html: string): Promise<Array<{ type: string; message?: string }>> {
		card.html = `<!doctype html><script>window.got=[];onmessage=(e)=>got.push(e.data)</script><iframe sandbox="allow-scripts" srcdoc="${demoSandboxPage(html).replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></iframe>`;
		const page = await browser.newPage();
		await page.goto(`${base}/card`, { waitUntil: "load" });
		await new Promise((resolve) => setTimeout(resolve, 2_200));
		const got = await page.evaluate("window.got") as Array<{ type: string; message?: string }>;
		await page.close();
		return got;
	}
	const signs = async (html: string) => (await messages(html)).filter((m) => m.type !== "demo-resize");

	it("tells the card when the block breaks a demo", async () => {
		const blocked = [{ type: "demo-blocked" }];
		for (const [why, html] of Object.entries({
			"a library from another host": `<p>x</p><script src="https://d3js.org/d3.v7.min.js"></script><script>d3.select("p")</script>`,
			"data that the demo waits for": `<p>x</p><script>(async()=>{var r=await fetch("https://example.com/data.json");show(r)})()</script>`,
			"a module from another host": `<p>x</p><script type="module">import x from "https://esm.sh/three";x()</script>`,
			"a worker": `<p>x</p><script>new Worker(URL.createObjectURL(new Blob(["1"])))</script>`,
			"nothing to see": `<img src="https://example.com/map.png">`,
			"a navigation": `<p>x</p><script>location.href="https://example.com/"</script>`,
		})) assert.deepEqual(await signs(html), blocked, why);
	});

	it("tells the card again when the card starts to listen after the demo", async () => {
		card.html = `<!doctype html><link rel="icon" href="data:,"><iframe sandbox="allow-scripts" srcdoc="${demoSandboxPage(`<p>x</p><script>location.href="https://example.com/"</script>`).replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></iframe>`;
		const page = await browser.newPage();
		await page.goto(`${base}/card`, { waitUntil: "load" });
		await new Promise((resolve) => setTimeout(resolve, 800));
		const got = await page.evaluate(`new Promise((done) => {
			var got = []; onmessage = (e) => got.push(e.data.type);
			document.querySelector("iframe").contentWindow.postMessage({ type: "demo-hello" }, "*");
			setTimeout(() => done(got), 300);
		})`) as string[];
		await page.close();
		assert.ok(got.includes("demo-blocked"), got.join());
	});

	it("tells nothing when the demo works in spite of the block, and keeps a normal error", async () => {
		assert.deepEqual(await signs(`<p>x</p><img src="https://example.com/a.png"><script>fetch("https://example.com/").catch(()=>{})</script>`), []);
		assert.deepEqual(await signs(`<p>x</p><img src="https://example.com/a.png"><script>throw new Error("boom")</script>`), [{ type: "demo-error", message: "Uncaught Error: boom" }]);
	});

	it("sends the content height to the card", async () => {
		const heights = (await messages(`<body style="margin:10px"><div style="height:700px"></div></body>`)).filter((m) => m.type === "demo-resize") as unknown as Array<{ height: number }>;
		assert.equal(heights.at(-1)?.height, 720);
	});

	it("the hidden test runs the same page, so a blocked demo fails with a reason", async () => {
		const page = await browser.newPage();
		try {
			const clean = await runDemoOnPage(page, "<p id=a>x</p><script>window.ready=7</script>", { settleMs: 100, probe: "[window.ready, document.querySelector('#a').textContent, parent !== window]" });
			assert.deepEqual(clean, { consoleErrors: [], pageErrors: [], failedRequests: [], probeResult: [7, "x", true], ok: true });
			hits.clear();
			for (const html of [
				`<script>fetch("${base}/hidden/a")</script>`,
				`<img src="${base}/hidden/b">`,
				`<script>location.href="${base}/hidden/c"</script>`,
				`<script>new WebSocket("${base.replace("http", "ws")}/hidden/d")</script>`,
			]) {
				const result = await runDemoOnPage(page, html, { settleMs: 300 });
				assert.equal(result.ok, false, html);
				assert.match(result.consoleErrors.join("\n"), /Content Security Policy/, html);
			}
			assert.deepEqual([...hits], []);
			const error = await runDemoOnPage(page, `<script>throw new Error("boom")</script>`, { settleMs: 100 });
			assert.match(error.pageErrors.join("\n"), /boom/);
		} finally {
			await page.close();
		}
	});
});
