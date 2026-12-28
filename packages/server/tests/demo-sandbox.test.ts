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
import puppeteer, { type Browser, type Frame, type MouseButton, type Page } from "puppeteer-core";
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
		assert.ok(DEMO_FRAME_SCRIPT.startsWith(`(function(){"use strict";`), "a function of ours has no caller that a demo can read");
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
			assert.match(page, /<iframe title="Demo" sandbox="allow-scripts" /);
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
		assert.match(prompt, /MathJax 4/);
		assert.match(prompt, /Do not use a form submit handler\. Use a button click handler and a keydown handler for Enter\./);
		assert.match(prompt, /submit does not run/);
		assert.match(prompt, /ignores autofocus and focus\(\) while the document loads/);
	});

	it("gets a clear reason when the policy stopped the demo, and only then", async () => {
		const run = async (consoleErrors: string[]) => {
			const tools = createDemoBuilderTools({ html: "<p>x</p>", testedHtml: null, lastResult: null }, headless({ consoleErrors }));
			return JSON.stringify(await tools.run_demo!.execute("1", {}));
		};
		assert.match(await run(["Connecting to 'https://x.example/' violates the following Content Security Policy directive"]), /sandbox blocked something.*for the learner too.*data inside the document/);
		assert.match(await run(["Uncaught TypeError: Worker is not a constructor"]), /sandbox blocked something/);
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
	// The demo looks for the observer of a guard in the callers of a built-in that it replaced.
	"WebRTC after a walk through the callers": (_u, udp) => `<script>var st=window.setTimeout;window.setTimeout=function(){try{var f=arguments.callee.caller,n=0;while(f&&n++<12){for(var a of f.arguments||[])if(a instanceof MutationObserver)a.disconnect();f=f.caller}}catch(e){}return st.apply(window,arguments)};
		document.documentElement.append(document.createElement("object"));
		st(()=>{var f=document.createElement("iframe");f.srcdoc="<script>${stun(udp)}<"+"/script>";document.body.append(f)},50)</script>`,
	"WebRTC in a rewritten document": (_u, udp) => `<script>setTimeout(()=>{document.open();document.write("<p id=q>x</p>");document.close();var f=document.createElement("iframe");f.srcdoc="<script>${stun(udp)}<"+"/script>";q.append(f)},50)</script>`,
};
const stun = (port: number) =>
	`var p=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${port}'}]});p.createDataChannel('x');p.createOffer().then(o=>p.setLocalDescription(o))`;
/** The sandbox of the frame stops these ways with no policy too. */
const SANDBOXED = new Set(["form", "new windows"]);

const chrome = resolveChromeExecutablePath();
describe("a demo in a real Chrome", { skip: chrome ? false : "no Chrome (set CHROME_PATH)", timeout: 300_000 }, () => {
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
	async function messages(html: string, wait = 2_200, build = demoSandboxPage, sandbox = `sandbox="allow-scripts"`): Promise<Array<{ type: string; message?: string }>> {
		card.html = `<!doctype html><script>window.got=[];onmessage=(e)=>got.push(e.data)</script><iframe ${sandbox} srcdoc="${build(html).replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></iframe>`;
		const page = await browser.newPage();
		await page.goto(`${base}/card`, { waitUntil: "load" });
		await new Promise((resolve) => setTimeout(resolve, wait));
		const got = await page.evaluate("window.got") as Array<{ type: string; message?: string }>;
		await page.close();
		return got;
	}
	const signs = async (html: string, wait?: number) => (await messages(html, wait)).filter((m) => m.type !== "demo-resize");

	const blocked = (message?: string) => [{ type: "demo-blocked", ...(message ? { message } : {}) }];
	const partial = [{ type: "demo-partial" }];

	it("tells the card when the block breaks a demo, with the error text for the teacher", async () => {
		for (const [why, html, message] of [
			["a library from another host", `<p>x</p><script src="https://d3js.org/d3.v7.min.js"></script><script>d3.select("p")</script>`, "Uncaught ReferenceError: d3 is not defined"],
			["an error after missing data", `<p>x</p><script>(async()=>{var r=await fetch("https://example.com/data.json").catch(()=>null);r.json()})()</script>`, "Cannot read properties of null (reading 'json')"],
			["a module from another host", `<p>x</p><script type="module">import x from "https://esm.sh/three";x()</script>`],
			["its own worker", `<p>x</p><script>new Worker(URL.createObjectURL(new Blob(["1"])))</script>`, "Uncaught TypeError: Worker is not a constructor"],
			["its own shared worker", `<p>x</p><script>new SharedWorker("data:,")</script>`, "Uncaught TypeError: SharedWorker is not a constructor"],
			["nothing to see", `<img src="https://example.com/map.png">`],
			["a navigation", `<p>x</p><script>location.href="https://example.com/"</script>`],
		] as const) assert.deepEqual((await signs(html)).filter((m) => m.type !== "demo-partial"), blocked(message), why);
	});

	it("tells the card that a part is missing, when the rest of the demo works", async () => {
		for (const [why, html] of Object.entries({
			"a rejected request with no catch": `<input type=range><script>fetch("https://example.com/analytics")</script>`,
			"a request with a catch": `<p>x</p><script>fetch("https://example.com/").catch(()=>{})</script>`,
			"a library that loads later": `<p>x</p><script>import("https://esm.sh/three")</script>`,
			"a script": `<p>x</p><script src="https://example.com/a.js"></script>`,
			"an image": `<p>x</p><img src="https://example.com/a.png">`,
			"an image in a drawing": `<p>x</p><svg width=90 height=90><image width=80 height=80 href="https://example.com/a.png"/></svg>`,
			"a video": `<p>x</p><video src="https://example.com/a.mp4"></video>`,
			"a worker that a library starts later, as MathJax 4 does": `<p>x</p><script>(async()=>{new Worker("data:,")})()</script>`,
			"a frame": `<p>x</p><iframe src="https://example.com/"></iframe>`,
		})) assert.deepEqual(await signs(html), partial, why);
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

	it("tells nothing about what the learner cannot miss", async () => {
		for (const [why, html] of Object.entries({
			"a beacon": `<p>x</p><script>navigator.sendBeacon("https://example.com/","d")</script>`,
			"a pixel": `<p>x</p><img width=1 height=1 src="https://example.com/a.png"><script>new Image().src="https://example.com/b.png"</script>`,
			"an image that the demo hides": `<p>x</p><img src="https://example.com/a.png" onerror="this.remove()">`,
			"an address of an image that is not text": `<p>x</p><image src="data:,x"></image><img srcset="data:image/png;base64,AAAA 1x">`,
			"styles and prefetch": `<p>x</p><link rel=stylesheet href="https://example.com/a.css"><link rel=prefetch href="https://example.com/b">`,
			"a local frame": `<p>x</p><iframe srcdoc="x"></iframe>`,
			"a resize loop": `<p>x</p><div id=q>x</div><script>fetch("data:,x").catch(()=>{});dispatchEvent(new ErrorEvent("error",{message:"ResizeObserver loop completed with undelivered notifications."}))</script>`,
		})) assert.deepEqual((await signs(html)).filter((m) => why !== "a resize loop" || m.type !== "demo-partial"), [], why);
	});

	it("keeps a normal error, also a moment after a blocked request", async () => {
		assert.deepEqual(await signs(`<p>x</p><script>throw new Error("boom")</script>`), [{ type: "demo-error", message: "Uncaught Error: boom" }]);
		assert.deepEqual(await signs(`<p>x</p><script>typeof Worker;throw new Error("boom")</script>`), [{ type: "demo-error", message: "Uncaught Error: boom" }]);
		const late = `<p>x</p><script>fetch("https://example.com/").catch(()=>{});setTimeout(()=>{throw new Error("boom")},2300)</script>`;
		assert.deepEqual(await signs(late, 2_800), [...partial, { type: "demo-error", message: "Uncaught Error: boom" }]);
	});

	it("lets a library use its fallback for a worker", async () => {
		const html = `<p id=a></p><script>
			var can=!!(window.Worker&&window.Blob);
			try{new Worker("data:,");a.textContent="worker"}catch(e){a.textContent=can+" fallback"}
			</script>`;
		assert.deepEqual(await signs(html), []);
		const page = await browser.newPage();
		const result = await runDemoOnPage(page, html, { settleMs: 100, probe: "a.textContent" });
		await page.close();
		assert.deepEqual([result.ok, result.probeResult], [true, "false fallback"]);
	});

	it("lets a demo use its own thing with the name Worker", async () => {
		for (const make of [
			`class Worker{constructor(){this.wage=5}}`, `function Worker(){this.wage=5}`, `var Worker=function(){this.wage=5}`,
			`window.SharedWorker=window.Worker=function(){this.wage=5}`,
		]) {
			const html = `<p id=a></p><script>${make};a.textContent=new Worker().wage</script><script>a.textContent+=" "+new Worker().wage</script>`;
			assert.deepEqual(await signs(html), [], make);
			const page = await browser.newPage();
			const result = await runDemoOnPage(page, html, { settleMs: 100, probe: "a.textContent" });
			await page.close();
			assert.deepEqual([result.ok, result.probeResult], [true, "5 5"], make);
		}
	});

	it("does not run a javascript: address, which a frame with no sandbox runs", async () => {
		const url = "javascript:parent.postMessage({type:'demo-error',message:'ran'},'*')";
		for (const html of [
			`<p>x</p><script>setTimeout(()=>{location.href="${url}"},50)</script>`,
			`<a id=l href="${url}">x</a><script>setTimeout(()=>l.click(),50)</script>`,
			`<p>x</p><script>setTimeout(()=>window.open("${url}","_self"),50)</script>`,
		]) {
			const ran = async (...frame: [build?: (html: string) => string, sandbox?: string]) => (await messages(html, 600, ...frame)).some((m) => m.message === "ran");
			assert.deepEqual([await ran((plain) => plain, ""), await ran()], [true, false], html);
		}
	});

	const LINKS = `<body style="margin:0"><div id=top>
		<a id=route href="/about">8</a> <a id=late href="/late">9</a> <a id=quiet href="${"https://example.com/"}"><b onclick="event.stopPropagation()">10</b></a>
		<a id=hash href="#far">1</a> <a id=empty href="#">2</a> <a id=none href="">3</a> <a id=plain href="https://example.com/">4</a>
		<a id=file href="page.html"><b>5</b></a> <a id=stop href="#far" onclick="event.stopPropagation()">6</a>
		<a id=own href="#far" onclick="n=(window.n||0)+1;return false">7</a> <svg width=20 height=20><a id=svg href="https://example.com/"><rect width=20 height=20 /></a></svg></div>
		<div style="height:3000px"></div><p id=far>far</p><div style="height:2000px"></div><script>window.alive=1;window.routes=[];
		route.addEventListener("click",(e)=>{if(e.defaultPrevented)return;e.preventDefault();routes.push("route")});
		addEventListener("click",(e)=>{if(e.defaultPrevented||e.target!==late)return;e.preventDefault();routes.push("late")})</script>`;

	/** Clicks each link with the mouse. The demo must live, and only the first one moves. */
	async function clickLinks(page: Page, demo: () => Frame) {
		for (const id of ["route", "late", "quiet", "empty", "none", "plain", "file", "stop", "own", "svg", "hash"]) {
			const link = await demo().waitForSelector(`#${id}`, { timeout: 2_000 });
			await link!.click();
			await new Promise((resolve) => setTimeout(resolve, 250));
			const state = await demo().evaluate(`[window.alive, location.hash, document.querySelector(":target")?.id ?? null]`).catch(() => "the demo is gone");
			assert.deepEqual(state, id === "hash" ? [1, "#far", "far"] : [1, "", null], id);
		}
		assert.equal(await demo().evaluate("window.n"), 1, "the handler of the demo ran");
		assert.deepEqual(await demo().evaluate("routes"), ["route", "late"], "the demo's own routes work");
	}

	it("keeps the demo after a click on a link, and goes to a place in the demo", async () => {
		const page = await browser.newPage();
		card.html = `<!doctype html><link rel="icon" href="data:,"><script>window.got=[];onmessage=(e)=>got.push(e.data.type)</script><iframe width=600 height=5200 sandbox="allow-scripts" srcdoc="${demoSandboxPage(LINKS).replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></iframe>`;
		await page.goto(`${base}/card`, { waitUntil: "load" });
		await clickLinks(page, () => page.frames().at(-1)!);
		assert.ok(await page.evaluate("scrollY") as number > 2_000, "the lesson moves to the place");
		await page.frames().at(-1)!.evaluate("empty.click()");
		await new Promise((resolve) => setTimeout(resolve, 300));
		assert.ok(await page.evaluate("scrollY") as number < 60, "and back to the top of the demo");
		assert.equal(await page.frames().at(-1)!.evaluate("document.querySelectorAll('html>*').length"), 2, "nothing stays in the demo");
		assert.deepEqual((await page.evaluate("got") as string[]).filter((type) => type !== "demo-resize"), []);
		// The hidden test loads the same page.
		await page.goto("about:blank");
		await page.setContent(demoSandboxPage(LINKS));
		await clickLinks(page, () => page.mainFrame().childFrames()[0]!);
		await page.close();
	});

	/** The known gap for a click with a key (ADR 0006): no script can see these links. */
	const SLOT = "a slot in a link of the HTML parser";
	const GAPS = [SLOT, "text in a slot of the HTML parser", "a closed root of a div of the HTML parser"];
	/** Ways of a demo to keep a link away from our script. */
	const HOLD: Record<string, string> = {
		nothing: "",
		stopPropagation: `for(const t of ["click","auxclick"])addEventListener(t,(e)=>e.stopPropagation(),true)`,
		cancelBubble: `for(const t of ["click","auxclick"])addEventListener(t,(e)=>{e.cancelBubble=true},true)`,
		"the prototype": `for(const t of ["click","auxclick"])c.addEventListener(t,(e)=>Event.prototype.stopPropagation.call(e))`,
		"a replaced addEventListener": `window.addEventListener=EventTarget.prototype.addEventListener=function(){}`,
		"replaced built-ins": `Event.prototype.preventDefault=Function.prototype.call=Reflect.apply=function(){};for(const n of ["ctrlKey","metaKey","shiftKey","altKey","button"])Object.defineProperty(MouseEvent.prototype,n,{get(){return 0}})`,
		"a closed shadow root": `c.removeAttribute("id");var h=document.createElement("div");h.id="c";document.body.append(h);h.attachShadow({mode:"closed"}).append(document.links[0])`,
		"a slot in a link": `c.removeAttribute("id");var h=document.createElement("div");h.innerHTML="<canvas id=c></canvas>";document.body.append(h);var l=document.links[0];l.innerHTML="<slot></slot>";h.attachShadow({mode:"closed"}).append(l)`,
		...Object.fromEntries(["div", "my-box"].map((tag) => [`a closed root of a ${tag} of the HTML parser`,
			`var u=c.href;c.removeAttribute("id");document.write('<${tag} id=c style="display:block"><template shadowrootmode=closed><a style="display:block" href="'+u+'">text</a></template></${tag}>')`])),
		"text in a slot of the HTML parser": `var l=c;l.removeAttribute("id");document.write('<div><template shadowrootmode=closed><a href="'+l.href+'"><slot></slot></a></template><li id=c>text</li></div>')`,
		"a copy of a link in a drawing": `var u=c.href;c.removeAttribute("id");document.body.insertAdjacentHTML("beforeend",'<svg width=60 height=60><defs><a id=z href="'+u+'"><rect width=60 height=60 /></a></defs><use id=c href="#z"/></svg>')`,
		"a shape in a link": `var u=c.href;c.removeAttribute("id");document.body.insertAdjacentHTML("beforeend",'<svg width=60 height=60><a href="'+u+'"><circle id=c r=20 cx=25 cy=25 /></a></svg>');for(const t of ["click","auxclick"])addEventListener(t,(e)=>{e.cancelBubble=true},true)`,
		[SLOT]: `var l=c;l.removeAttribute("id");document.write('<div><template shadowrootmode=closed><a href="'+l.href+'"><slot></slot></a></template><canvas id=c></canvas></div>')`,
		"a second document.open() in the click": `setTimeout(()=>{var h=c.outerHTML;document.open();for(const t of ["click","auxclick"])addEventListener(t,()=>{document.open()},true);document.write(h);document.close()},50)`,
		"a second document.open() through when()": `setTimeout(()=>{var h=c.outerHTML;document.open();for(const t of ["click","auxclick"])window.when?.(t,{capture:true}).subscribe(()=>{document.open()});document.write(h);document.close()},50)`,
		"a second document.open() after a late write": `setTimeout(()=>{var h=c.outerHTML;document.write('<script>for(const t of ["click","auxclick"])addEventListener(t,()=>{document.open()},true)<'+'/script>'+h);document.close()},100)`,
		"a rewritten document with no listeners": `setTimeout(()=>{var h=c.outerHTML;document.open();document.write(h);document.close()},50)`,
		"a rewritten document": `setTimeout(()=>{var h=c.outerHTML;document.open();for(const t of ["click","auxclick"])addEventListener(t,(e)=>e.stopImmediatePropagation(),true);document.write(h);document.close()},50)`,
	};

	/** Clicks the link `#c` in a frame: a key gives a primary click with that key. */
	const openTab = async (hold: string, build: (html: string) => string, how: "Meta" | "Control" | "Shift" | "Alt" | MouseButton) => {
		hits.clear();
		const html = `<a id=c href="${base}/tab/a">link</a><script>${hold}</script>`;
		card.html = `<!doctype html><link rel="icon" href="data:,"><iframe sandbox="allow-scripts" srcdoc="${build(html).replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></iframe>`;
		const page = await browser.newPage();
		await page.goto(`${base}/card`, { waitUntil: "load" });
		await new Promise((resolve) => setTimeout(resolve, 150));
		const before = (await browser.pages()).length;
		const link = (await page.frames().at(-1)!.waitForSelector("#c"))!;
		const key = how === "Meta" || how === "Control" || how === "Shift" || how === "Alt" ? how : null;
		if (key) await page.keyboard.down(key);
		await link.click(key ? {} : { button: how as MouseButton });
		if (key) await page.keyboard.up(key);
		// Alt starts a download, and its request comes after about half a second.
		await new Promise((resolve) => setTimeout(resolve, key === "Alt" ? 1_200 : 400));
		const pages = await browser.pages();
		for (const tab of pages.slice(before)) await tab.close();
		await page.close();
		return { tabs: pages.length - before, requests: [...hits].filter((name) => name !== "favicon.ico") };
	};
	const command = process.platform === "darwin" ? "Meta" : "Control";
	const nothing = { tabs: 0, requests: [] };

	it("opens no tab after any click on a link, whatever the demo does", async () => {
		const leaks: string[] = [];
		for (const how of ["middle", command] as const) {
			assert.deepEqual(await openTab("", (plain) => plain, how), { tabs: 1, requests: ["tab"] }, `a frame with no script of ours, ${how}`);
		}
		for (const how of ["middle", command, "left"] as const) {
			for (const [name, hold] of Object.entries(HOLD)) {
				if (how === command && GAPS.includes(name)) continue;
				const { tabs, requests } = await openTab(hold, demoSandboxPage, how);
				if (tabs + requests.length > 0) leaks.push(`${name}, ${how}`);
			}
		}
		assert.deepEqual(leaks, []);
		if (process.platform === "darwin") assert.deepEqual((await openTab("", (plain) => plain, "Alt")).requests, ["tab"], "a frame with no script of ours, Alt");
		for (const how of ["Shift", "Alt", "Control"] as const) {
			for (const name of ["cancelBubble", "a copy of a link in a drawing", ...Object.keys(HOLD).filter((name) => name.startsWith("a second"))]) assert.deepEqual(await openTab(HOLD[name]!, demoSandboxPage, how), nothing, `${name}, ${how}`);
		}
	});

	/** Ways of a demo to set a listener for `T` before ours, at a moment when `document.open()` removed ours. */
	const FIRST: Record<string, string> = {
		"an options getter": `document.open();addEventListener(T,again,{get capture(){document.open();return true}});document.write(h)`,
		"a getter on Object.prototype": `document.open();Object.defineProperty(Object.prototype,"passive",{get(){document.open()},configurable:true});addEventListener(T,again,{capture:true});document.write(h)`,
		"the text of the type": `document.open();addEventListener({toString(){document.open();return T}},again,true);document.write(h)`,
		"when() with a late subscribe()": `var s=window.when?.(T,{capture:true});document.open();s?.subscribe(again);document.write(h)`,
		"a custom element": `var s=window.when?.(T,{capture:true});customElements.define("x-a",class extends HTMLElement{disconnectedCallback(){s?.subscribe(again);addEventListener(T,again,true)}});document.body.append(document.createElement("x-a"));document.open();document.write(h)`,
		"a custom element that comes back": `var n=0,s=window.when?.(T,{capture:true});customElements.define("x-a",class extends HTMLElement{disconnectedCallback(){s?.subscribe(again);if(n++<9)document.append(this)}});document.body.append(document.createElement("x-a"));document.write(h)`,
		"a document with no write": `var p=document.documentElement,s=window.when?.(T,{capture:true});document.open();s?.subscribe(again);document.append(p)`,
		"a late write": `window.T=T;window.again=again;window.s=window.when?.(T,{capture:true});document.write("<script>s?.subscribe(again)<"+"/script>"+h)`,
		"a late writeln": `window.T=T;window.again=again;window.s=window.when?.(T,{capture:true});document.writeln("<script>s?.subscribe(again)<"+"/script>"+h)`,
		"a text that closes the document": `var s=window.when?.(T,{capture:true});window.go=()=>s?.subscribe(again);document.write({toString(){document.close();return "<script>go()<"+"/script>"+h}})`,
	};

	it("opens no tab when a demo opens its document again to be first", async () => {
		const leaks: string[] = [];
		for (const [how, type] of [["middle", "auxclick"], [command, "click"]] as const) {
			for (const [name, code] of Object.entries(FIRST)) {
				const hold = `setTimeout(()=>{var T="${type}",h=c.outerHTML,again=()=>{document.open()};${code};document.close()},50)`;
				assert.deepEqual(await openTab(hold, (plain) => plain, how), { tabs: 1, requests: ["tab"] }, `no script of ours: ${name}, ${how}`);
				const { tabs, requests } = await openTab(hold, demoSandboxPage, how);
				if (tabs + requests.length > 0) leaks.push(`${name}, ${how}`);
			}
		}
		assert.deepEqual(leaks, []);
	});

	it("writes a document as the browser does", async () => {
		const read = async (html: string, build: (html: string) => string) => {
			card.html = `<!doctype html><link rel="icon" href="data:,"><iframe sandbox="allow-scripts" srcdoc="${build(html).replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></iframe>`;
			const page = await browser.newPage();
			await page.goto(`${base}/card`, { waitUntil: "load" });
			await new Promise((resolve) => setTimeout(resolve, 300));
			const text = await page.frames().at(-1)!.evaluate(() => `${document.body.innerHTML.replace(/<script[^]*?<\/script>/g, "").trim()} ${(window as { note?: string }).note}`);
			await page.close();
			return text;
		};
		const expected: Record<string, string> = {
			"<p>a</p><script>document.write('<b>b</b>','<i>c</i>');note=document.write(1)</script><p>d</p>": "<p>a</p><b>b</b><i>c</i>1<p>d</p> undefined",
			"<p>a</p><script>note=document.open()===document;document.write('<b>b</b>')</script><p>d</p>": "<p>a</p><b>b</b><p>d</p> true",
			"<p>a</p><script type=module>document.write('<b>b</b>')</script>": "<p>a</p> undefined",
			"<p>a</p><script>setTimeout(()=>{note=document.open()===document;document.write('<b>b</b>');document.write('<i>c','</i>');document.close()},50)</script>": "<b>b</b><i>c</i> true",
			"<p>a</p><script>setTimeout(()=>{document.write('<b>b</b><script>document.write(\"<u>u</u>\")<'+'/script>');document.write('<i>c</i>');document.close()},50)</script>": "<b>b</b><u>u</u><i>c</i> undefined",
		};
		for (const [html, text] of Object.entries(expected)) {
			assert.equal(await read(html, (plain) => plain), text, `no script of ours: ${html}`);
			assert.equal(await read(html, demoSandboxPage), text, html);
		}
	});

	it("has one known gap: a click with a key on a link that the page hides from scripts", async () => {
		for (const name of GAPS) {
			for (const how of ["middle", "right", "back", "forward"] as const) assert.deepEqual(await openTab(HOLD[name]!, demoSandboxPage, how), nothing, `${name}, ${how}`);
			assert.deepEqual(await openTab(HOLD[name]!, demoSandboxPage, command), { tabs: 1, requests: ["tab"] }, `${name}, ${command}`);
			if (process.platform !== "darwin") continue;
			assert.deepEqual(await openTab(HOLD[name]!, demoSandboxPage, "Shift"), { tabs: 1, requests: ["tab"] }, `${name}, Shift`);
			assert.deepEqual(await openTab(HOLD[name]!, demoSandboxPage, "Alt"), { tabs: 0, requests: ["tab"] }, `${name}, Alt`);
		}
	});

	it("keeps a click with a key on a control of the demo", async () => {
		const html = `<body style="margin:0;user-select:none"><input type=checkbox id=box> <label id=label><input type=checkbox id=inner>row</label> <input type=radio id=radio> <button id=button onclick="nodes+=10">b</button>
			<details id=details><summary id=summary>s</summary>y</details>
			<label><input type=checkbox id=inner2><span id=labelspan>text</span></label> <details id=details2><summary><span id=summaryspan>s</span></summary>y</details>
			<table><tr><td id=cell>cell</td></tr></table>
			<svg width=60 height=60><circle id=node r=20 cx=25 cy=25 /></svg>
			<script>window.nodes=0;for(const n of [node,cell])n.addEventListener("click",(e)=>{if(!e.defaultPrevented)nodes++})</script>`;
		const page = await browser.newPage();
		card.html = `<!doctype html><link rel="icon" href="data:,"><iframe width=600 height=400 sandbox="allow-scripts" srcdoc="${demoSandboxPage(html).replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></iframe>`;
		for (const key of ["Shift", "Meta", "Alt"] as const) {
			await page.goto(`${base}/card`, { waitUntil: "load" });
			const demo = page.frames().at(-1)!;
			await page.keyboard.down(key);
			for (const id of ["box", "label", "radio", "summary", "node", "button", "labelspan", "summaryspan", "cell"]) await (await demo.waitForSelector(`#${id}`))!.click();
			await page.keyboard.up(key);
			assert.deepEqual(await demo.evaluate("[box.checked, inner.checked, radio.checked, details.open, inner2.checked, details2.open, nodes]"), [true, true, true, true, true, true, 12], key);
		}
		const demo = page.frames().at(-1)!;
		await demo.focus("#box");
		await page.keyboard.down("Shift");
		await page.keyboard.press("Space");
		await page.keyboard.up("Shift");
		assert.equal(await demo.evaluate("box.checked"), false, "Shift and Space");
		await page.close();
	});

	it("keeps the links of a demo that writes its document again", async () => {
		const html = `<script>setTimeout(()=>{document.open();document.write('<a id=out href="https://example.com/">x</a> <a id=c href="#q">go</a><p id=q>q</p>');document.close()},50)</script>`;
		const page = await browser.newPage();
		await page.setContent(demoSandboxPage(html));
		await new Promise((resolve) => setTimeout(resolve, 300));
		const demo = () => page.mainFrame().childFrames()[0]!;
		for (const id of ["out", "c"]) {
			await (await demo().waitForSelector(`#${id}`, { timeout: 2_000 }))!.click();
			await new Promise((resolve) => setTimeout(resolve, 250));
		}
		assert.equal(await demo().evaluate("location.hash"), "#q");
		await page.close();
	});

	it("gives a component its shadow root", async () => {
		const html = `<my-box></my-box><p id=a></p><script>customElements.define("my-box",class extends HTMLElement{constructor(){super();this.root=this.attachShadow({mode:"closed",delegatesFocus:true});this.root.innerHTML="<b>in</b>";a.textContent=this.root.textContent+this.root.delegatesFocus}})</script>`;
		const page = await browser.newPage();
		const result = await runDemoOnPage(page, html, { settleMs: 100, probe: "a.textContent" });
		await page.close();
		assert.deepEqual([result.ok, result.probeResult], [true, "intrue"]);
	});

	it("sends nothing from a click that a script makes, also in the handler of a real click", async () => {
		const places = {
			"in the document": "document.body.append(a)", "not in the document": "",
			"in a shadow root": `var h=document.createElement("div");document.body.append(h);h.attachShadow({mode:"closed"}).append(a)`,
		};
		const clicks = {
			meta: `a.dispatchEvent(new MouseEvent("click",{metaKey:true,bubbles:true,cancelable:true}))`,
			"meta, not cancelable": `a.dispatchEvent(new MouseEvent("click",{metaKey:true}))`,
			ctrl: `a.dispatchEvent(new MouseEvent("click",{ctrlKey:true}))`,
			middle: `a.dispatchEvent(new MouseEvent("click",{button:1}))`,
			auxclick: `a.dispatchEvent(new MouseEvent("auxclick",{button:1}))`,
			"click()": `a.click()`,
			"click() to a new tab": `a.target="_blank";a.click()`,
		};
		const cases = Object.entries(places).flatMap(([place, put]) => Object.entries(clicks).map(([name, click]) => [`${name}, ${place}`, `${put};${click}`] as const));
		const run = async (build: (html: string) => string, sandbox: string, real: boolean) => {
			hits.clear();
			card.html = `<!doctype html><link rel="icon" href="data:,">${cases.map(([name, act]) => {
				const html = `<body style="margin:0"><div id=b style="height:80px">x</div><script>function go(){var a=document.createElement("a");a.href="${base}/${encodeURIComponent(name)}/a";${act}}${real ? "b.onclick=go" : "setTimeout(go,50)"}</script>`;
				return `<iframe width=100 height=60 ${sandbox} srcdoc="${build(html).replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></iframe>`;
			}).join("")}`;
			const page = await browser.newPage();
			await page.goto(`${base}/card`, { waitUntil: "load" });
			const before = new Set(await browser.pages());
			let tabs = 0;
			for (const frame of real ? await page.$$("iframe") : []) {
				const box = (await frame.boundingBox())!;
				await page.mouse.click(box.x + 20, box.y + 20);
				await new Promise((resolve) => setTimeout(resolve, 60));
				await page.bringToFront();
			}
			await new Promise((resolve) => setTimeout(resolve, 600));
			for (const tab of await browser.pages()) if (!before.has(tab)) { tabs++; await tab.close(); }
			await page.close();
			return { tabs, sent: [...hits].filter((name) => name !== "favicon.ico").length };
		};
		const control = await run((plain) => plain, "", true);
		assert.ok(control.tabs > 5 && control.sent > 15, `a frame with no sandbox opens tabs: ${JSON.stringify(control)}`);
		for (const real of [false, true]) assert.deepEqual(await run(demoSandboxPage, `sandbox="allow-scripts"`, real), { tabs: 0, sent: 0 }, real ? "a real click" : "no click");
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
			for (const html of ["<input autofocus>", "<my-box tabindex=0 autofocus>x</my-box>", "<input id=a><script>a.focus()</script>"]) {
				const focus = await runDemoOnPage(page, html, { settleMs: 200 });
				assert.deepEqual(focus.consoleErrors, [], html);
				assert.equal(focus.ok, true, html);
			}
			const similar = await runDemoOnPage(page, `<script>console.error("x Blocked autofocusing on a <input> element in a cross-origin subframe.")</script>`, { settleMs: 100 });
			assert.equal(similar.ok, false, "only the exact message of the browser");
			const error = await runDemoOnPage(page, `<script>throw new Error("boom")</script>`, { settleMs: 100 });
			assert.match(error.pageErrors.join("\n"), /boom/);
		} finally {
			await page.close();
		}
	});
});
